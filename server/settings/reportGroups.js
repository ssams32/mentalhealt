export const REPORT_GROUPS = ['회복', '청년', '아동/청소년', '자살', '나이', ''];

const ICHEON_TEAM_REPORTS = { 증진팀: '나이', 회복팀: '회복', 자살예방센터: '자살' };
const ICHEON_SUB_TEAM_REPORTS = { 회복: '회복', 청년: '청년', 아청: '아동/청소년', 자살: '자살' };

/**
 * Settings with a case-meeting report group on every team and sub-team. Groups the centre never chose
 * take the grouping the report used before it was configurable, so settings saved earlier keep their numbers.
 */
export function withReportGroups(settings) {
    const chosen = settings.subTeamReports || {};
    return {
        ...settings,
        teams: (settings.teams || []).map(team => ({ ...team, report: team.report ?? ICHEON_TEAM_REPORTS[team.name] ?? '' })),
        subTeamReports: Object.fromEntries((settings.subTeams || []).map(name => [name, chosen[name] ?? ICHEON_SUB_TEAM_REPORTS[name] ?? ''])),
    };
}

export function reportGroupsError({ teams, subTeamReports }) {
    const known = group => REPORT_GROUPS.includes(group);
    const badTeam = (teams || []).some(team => team && team.report !== undefined && !known(team.report));
    const badSubTeams = subTeamReports !== undefined
        && (!subTeamReports || typeof subTeamReports !== 'object' || Array.isArray(subTeamReports) || !Object.values(subTeamReports).every(known));
    return badTeam || badSubTeams ? '보고서 구분 값이 올바르지 않습니다.' : null;
}
