export interface StaffMember {
    id?: string;
    name: string;
    team?: string;
    assignedBusinesses?: readonly string[];
}

const COMBINED_CHILD_YOUTH_STEMS = new Set(['아동청소년', '아청']);
const ALL_CHILD_YOUTH_STEMS = new Set(['아동청소년', '아청', '아동', '청소년']);

const CHILD_YOUTH_SUFFIX_PATTERN =
    /(?:정신건강사업팀|정신건강지원팀|정신건강복지팀|정신건강팀|정신건강사업|정신건강|사례관리팀|사업팀|지원팀|관리팀|복지팀|상담팀|예방팀|센터|부서|파트|사업|과|팀)$/;

function toChildYouthStem(raw?: string): string {
    const compact = String(raw ?? '')
        .normalize('NFC')
        .replace(/[\s\u200B-\u200D\uFEFF·ㆍ•∙./\-_&+,()]/g, '')
        .replace(/^아동및청소년/, '아동청소년');
    if (!compact) return '';
    return compact.replace(CHILD_YOUTH_SUFFIX_PATTERN, '') || compact;
}

export function isChildYouthTeamName(team?: string): boolean {
    return ALL_CHILD_YOUTH_STEMS.has(toChildYouthStem(team));
}

function hasMultipleChildYouthTeams(configuredTeams?: readonly string[]): boolean {
    if (!Array.isArray(configuredTeams) || configuredTeams.length < 2) return false;
    let count = 0;
    for (const team of configuredTeams) {
        if (isChildYouthTeamName(team)) {
            count += 1;
            if (count > 1) return true;
        }
    }
    return false;
}

export function isMatchingStaffTeam(
    staffTeam: string | undefined,
    selectedTeam: string | undefined,
    configuredTeams?: readonly string[]
): boolean {
    const target = (selectedTeam || '').trim();
    if (!target) return true;
    const candidate = (staffTeam || '').trim();
    if (!candidate) return false;
    if (candidate === target) return true;

    const targetStem = toChildYouthStem(target);
    const candidateStem = toChildYouthStem(candidate);
    if (!ALL_CHILD_YOUTH_STEMS.has(targetStem) || !ALL_CHILD_YOUTH_STEMS.has(candidateStem)) {
        return false;
    }
    if (hasMultipleChildYouthTeams(configuredTeams)) {
        if (COMBINED_CHILD_YOUTH_STEMS.has(targetStem) && COMBINED_CHILD_YOUTH_STEMS.has(candidateStem)) {
            return true;
        }
        return targetStem === candidateStem;
    }
    return true;
}

export function matchConfiguredTeam(
    team: string | undefined,
    configuredTeams: readonly string[]
): string | undefined {
    const trimmed = (team || '').trim();
    if (!trimmed) return undefined;
    const exact = configuredTeams.find((t) => t.trim() === trimmed);
    if (exact) return exact;
    if (isChildYouthTeamName(trimmed)) {
        const matched = configuredTeams.filter((t) => isMatchingStaffTeam(trimmed, t, configuredTeams));
        if (matched.length === 1) return matched[0];
    }
    return undefined;
}

export function normalizeAssignedBusinesses(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

export function isMatchingAssignedBusiness(
    assignedBusinesses: readonly string[] | undefined,
    selectedTeam: string | undefined,
    configuredTeams?: readonly string[]
): boolean {
    if (!Array.isArray(assignedBusinesses) || assignedBusinesses.length === 0) return false;
    return assignedBusinesses.some((business) => isMatchingStaffTeam(business, selectedTeam, configuredTeams));
}

export function isStaffAssignedToTeam(
    staff: StaffMember,
    selectedTeam: string | undefined,
    configuredTeams?: readonly string[]
): boolean {
    const target = (selectedTeam || '').trim();
    if (!target) return true;
    return (
        isMatchingStaffTeam(staff.team, target, configuredTeams) ||
        isMatchingAssignedBusiness(staff.assignedBusinesses, target, configuredTeams)
    );
}

export function formatStaffOptionLabel(staff: StaffMember): string {
    const team = (staff.team || '').trim();
    return team ? `${staff.name} (${team})` : staff.name;
}

export function filterStaffByTeam<T extends StaffMember>(
    staffList: T[],
    team?: string,
    configuredTeams?: readonly string[]
): T[] {
    const selectedTeam = (team || '').trim();
    if (!selectedTeam) return staffList;
    return staffList.filter((staff) => isStaffAssignedToTeam(staff, selectedTeam, configuredTeams));
}

export function resolveAssigneeForTeam(
    currentAssignee: string | undefined,
    team: string | undefined,
    staffList: StaffMember[],
    configuredTeams?: readonly string[]
): string {
    if (!currentAssignee) return '';
    const teamStaff = filterStaffByTeam(staffList, team, configuredTeams);
    return teamStaff.some((staff) => staff.name === currentAssignee) ? currentAssignee : '';
}
