export interface StaffMember {
    name: string;
    team?: string;
}

export function filterStaffByTeam<T extends StaffMember>(staffList: T[], team?: string): T[] {
    const selectedTeam = (team || '').trim();
    if (!selectedTeam) return staffList;
    return staffList.filter((staff) => (staff.team || '').trim() === selectedTeam);
}

export function resolveAssigneeForTeam(
    currentAssignee: string | undefined,
    team: string | undefined,
    staffList: StaffMember[]
): string {
    if (!currentAssignee) return '';
    const teamStaff = filterStaffByTeam(staffList, team);
    return teamStaff.some((staff) => staff.name === currentAssignee) ? currentAssignee : '';
}
