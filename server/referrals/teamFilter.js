/**
 * Whether a referral belongs to the team asked for. Records of the branch with sub-teams
 * also count for the sub-team written on them.
 */
export function inTeam(referral, team, branchTeam) {
    return referral.team === team || (Boolean(branchTeam) && referral.team === branchTeam && referral.subTeam === team);
}
