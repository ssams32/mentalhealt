export const TEAM_NAME_FIELDS = {
    Referrals: 'team',
    Trash: 'team',
    Users: 'team',
    PendingReferrals: 'assignedTeam',
    SurveySubmissions: 'assignedDepartmentId',
    Asset_Assets: 'team',
    Asset_InventoryPlans: 'team',
    UnregisteredCandidates: 'team',
    VoiceCalls: 'assignedDepartmentId',
    SuicideAttempters: 'team',
};

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

const pairsOf = (rows, known) => (Array.isArray(rows) ? rows : [])
    .map((row) => [clean(row && row.was), clean(row && row.name)])
    .filter(([from, to]) => from && to && from !== to && known.includes(from));

export function teamRenamesOf(current, next) {
    const names = (next.teams || []).map((team) => clean(team && team.name));
    if (new Set(names).size !== names.length) throw new Error('같은 이름의 팀이 둘 있습니다. 팀 이름을 서로 다르게 적어 주세요.');
    return {
        teams: pairsOf(next.teams, (current.teams || []).map((team) => team.name)),
        subTeams: pairsOf(next.subTeams, current.subTeams || []),
    };
}

export function renameTeamsIn(tables, renames, branchTeam) {
    const teamTo = new Map(renames.teams || []);
    const subTeamTo = new Map(renames.subTeams || []);
    const changed = {};
    const counts = {};
    const subTeamTables = new Set(['Referrals', 'Trash', 'UnregisteredCandidates']);

    for (const [table, field] of Object.entries(TEAM_NAME_FIELDS)) {
        if (!(table in tables)) continue;
        const rows = Array.isArray(tables[table]) ? tables[table] : [];
        let count = 0;
        const next = rows.map((row) => {
            if (!row || typeof row !== 'object') return row;
            const currentTeam = row[field];
            const team = teamTo.has(currentTeam) ? teamTo.get(currentTeam) : currentTeam;
            const hasSubTeam = subTeamTables.has(table) && Object.prototype.hasOwnProperty.call(row, 'subTeam');
            const subTeam = subTeamTables.has(table) && team === branchTeam && subTeamTo.has(row.subTeam)
                ? subTeamTo.get(row.subTeam)
                : row.subTeam;
            const owningDept = table === 'VoiceCalls' && teamTo.has(row.owningDepartmentId)
                ? teamTo.get(row.owningDepartmentId)
                : row.owningDepartmentId;
            let assignedBusinesses = row.assignedBusinesses;
            let assignedBusinessesChanged = false;
            if (table === 'Users' && Array.isArray(row.assignedBusinesses)) {
                const seenBiz = new Set();
                const remapped = [];
                for (const biz of row.assignedBusinesses) {
                    const nextBiz = teamTo.has(biz) ? teamTo.get(biz) : biz;
                    if (nextBiz !== biz) assignedBusinessesChanged = true;
                    if (typeof nextBiz === 'string' && nextBiz) {
                        if (!seenBiz.has(nextBiz)) {
                            seenBiz.add(nextBiz);
                            remapped.push(nextBiz);
                        }
                    } else {
                        remapped.push(nextBiz);
                    }
                }
                if (assignedBusinessesChanged || remapped.length !== row.assignedBusinesses.length) {
                    assignedBusinesses = remapped;
                    assignedBusinessesChanged = true;
                }
            }

            if (
                team === currentTeam &&
                subTeam === row.subTeam &&
                owningDept === row.owningDepartmentId &&
                !assignedBusinessesChanged
            ) {
                return row;
            }
            count += 1;
            const updated = { ...row };
            if (team !== currentTeam) {
                updated[field] = team;
            }
            if (hasSubTeam || subTeam !== row.subTeam) {
                updated.subTeam = subTeam;
            }
            if (table === 'VoiceCalls' && owningDept !== row.owningDepartmentId) {
                updated.owningDepartmentId = owningDept;
            }
            if (table === 'Users' && assignedBusinessesChanged) {
                updated.assignedBusinesses = assignedBusinesses;
            }
            return updated;
        });
        if (count) {
            changed[table] = next;
            counts[table] = count;
        }
    }
    return { changed, counts };
}

export function renameSettingsFields(settings, renames) {
    if (!settings || typeof settings !== 'object') return settings;
    const teamTo = new Map(renames?.teams || []);
    const subTeamTo = new Map(renames?.subTeams || []);
    if (teamTo.size === 0 && subTeamTo.size === 0) return settings;

    const next = { ...settings };

    if (typeof next.subTeamParent === 'string' && teamTo.has(next.subTeamParent)) {
        next.subTeamParent = teamTo.get(next.subTeamParent);
    }

    if (next.subTeamReports && typeof next.subTeamReports === 'object' && !Array.isArray(next.subTeamReports)) {
        const nextReports = {};
        for (const [subName, group] of Object.entries(next.subTeamReports)) {
            const targetName = subTeamTo.has(subName) ? subTeamTo.get(subName) : subName;
            nextReports[targetName] = group;
        }
        next.subTeamReports = nextReports;
    }

    if (Array.isArray(next.caseAnalysisExtraStaff)) {
        next.caseAnalysisExtraStaff = next.caseAnalysisExtraStaff.map((staff) => {
            if (!staff || typeof staff !== 'object') return staff;
            const mappedTeam = teamTo.has(staff.team) ? teamTo.get(staff.team) : staff.team;
            return mappedTeam === staff.team ? staff : { ...staff, team: mappedTeam };
        });
    }

    if (Array.isArray(next.caseMeetingDetailTeams)) {
        const seenDetail = new Set();
        const mappedDetail = [];
        for (const rawTeam of next.caseMeetingDetailTeams) {
            const mapped = teamTo.has(rawTeam) ? teamTo.get(rawTeam) : rawTeam;
            if (typeof mapped === 'string' && mapped && !seenDetail.has(mapped)) {
                seenDetail.add(mapped);
                mappedDetail.push(mapped);
            }
        }
        next.caseMeetingDetailTeams = mappedDetail;
    }

    return next;
}

export function renameIntakeAssignmentSettings(intakeSettings, renames) {
    if (!intakeSettings || typeof intakeSettings !== 'object') return { changed: false, settings: intakeSettings };
    const teamTo = new Map(renames?.teams || []);
    if (teamTo.size === 0) return { changed: false, settings: intakeSettings };

    let mutated = false;
    const next = { ...intakeSettings };

    if (typeof next.defaultTeam === 'string' && teamTo.has(next.defaultTeam)) {
        next.defaultTeam = teamTo.get(next.defaultTeam);
        mutated = true;
    }

    if (Array.isArray(next.teams)) {
        const mapped = next.teams.map((t) => (teamTo.has(t) ? teamTo.get(t) : t));
        if (mapped.some((t, i) => t !== next.teams[i])) {
            next.teams = mapped;
            mutated = true;
        }
    }

    if (next.teamAssigners && typeof next.teamAssigners === 'object' && !Array.isArray(next.teamAssigners)) {
        const mappedMap = {};
        for (const [teamName, val] of Object.entries(next.teamAssigners)) {
            const targetTeam = teamTo.has(teamName) ? teamTo.get(teamName) : teamName;
            if (targetTeam !== teamName) mutated = true;
            mappedMap[targetTeam] = val;
        }
        next.teamAssigners = mappedMap;
    }

    if (next.teamReceivers && typeof next.teamReceivers === 'object' && !Array.isArray(next.teamReceivers)) {
        const mappedReceivers = {};
        for (const [teamName, val] of Object.entries(next.teamReceivers)) {
            const targetTeam = teamTo.has(teamName) ? teamTo.get(teamName) : teamName;
            if (targetTeam !== teamName) mutated = true;
            mappedReceivers[targetTeam] = val;
        }
        next.teamReceivers = mappedReceivers;
    }

    if (next.regionTeamMap && typeof next.regionTeamMap === 'object' && !Array.isArray(next.regionTeamMap)) {
        const mappedRegions = {};
        for (const [region, teamName] of Object.entries(next.regionTeamMap)) {
            const targetTeam = teamTo.has(teamName) ? teamTo.get(teamName) : teamName;
            if (targetTeam !== teamName) mutated = true;
            mappedRegions[region] = targetTeam;
        }
        next.regionTeamMap = mappedRegions;
    }

    return { changed: mutated, settings: next };
}
