const OFFICE_ENDING = /(분소|지소|센터|지원팀|팀)$/;

/** The short word staff use for the branch with sub-teams: '남부분소' → '남부'. Empty when there is no such branch. */
export function branchWordOf(branchTeam: string): string {
    const name = (branchTeam || '').trim();
    return name.replace(OFFICE_ENDING, '') || name;
}

/** Whether a piece of text names the branch, by its full name or its short word. */
export function mentionsBranch(text: string, branchTeam: string): boolean {
    const word = branchWordOf(branchTeam);
    return Boolean(word) && text.includes(word);
}
