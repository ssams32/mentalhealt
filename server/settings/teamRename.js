/** Stored records that hold a team name, and the field each one uses. */
export const TEAM_NAME_FIELDS = {
    Referrals: 'team',
    Users: 'team',
    PendingReferrals: 'assignedTeam',
    SurveySubmissions: 'assignedDepartmentId',
    Asset_Assets: 'team',
    Asset_InventoryPlans: 'team',
};

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

const pairsOf = (rows, known) => (Array.isArray(rows) ? rows : [])
    .map((row) => [clean(row && row.was), clean(row && row.name)])
    .filter(([from, to]) => from && to && from !== to && known.includes(from));

/**
 * Old and new names of the teams and sub-teams an admin renamed. Each row of `next` carries the name it
 * had when the page was opened in `was`; rows without it are new.
 */
export function teamRenamesOf(current, next) {
    const names = (next.teams || []).map((team) => clean(team && team.name));
    if (new Set(names).size !== names.length) throw new Error('같은 이름의 팀이 둘 있습니다. 팀 이름을 서로 다르게 적어 주세요.');
    return {
        teams: pairsOf(next.teams, (current.teams || []).map((team) => team.name)),
        subTeams: pairsOf(next.subTeams, current.subTeams || []),
    };
}

/**
 * The stored records with renamed teams carried over, and how many records changed in each.
 * Sub-teams are renamed only on referrals of `branchTeam`. Tables nothing changed in are left out.
 */
export function renameTeamsIn(tables, renames, branchTeam) {
    const teamTo = new Map(renames.teams);
    const subTeamTo = new Map(renames.subTeams || []);
    const changed = {};
    const counts = {};
    for (const [table, field] of Object.entries(TEAM_NAME_FIELDS)) {
        const rows = Array.isArray(tables[table]) ? tables[table] : [];
        let count = 0;
        const next = rows.map((row) => {
            if (!row || typeof row !== 'object') return row;
            const team = teamTo.has(row[field]) ? teamTo.get(row[field]) : row[field];
            const subTeam = table === 'Referrals' && team === branchTeam && subTeamTo.has(row.subTeam) ? subTeamTo.get(row.subTeam) : row.subTeam;
            if (team === row[field] && subTeam === row.subTeam) return row;
            count += 1;
            return { ...row, [field]: team, ...(table === 'Referrals' ? { subTeam } : {}) };
        });
        if (count) { changed[table] = next; counts[table] = count; }
    }
    return { changed, counts };
}
