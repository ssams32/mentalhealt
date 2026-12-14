import type { Referral, SuicideAttempterReferral } from '../types';

export const NEGLECT_DAYS_BY_CRI: Record<string, number> = { a: 7, b: 7, c: 14, d: 30, e: 30 };
export const ATTEMPTER_NEGLECT_DAYS = 7;
export const REPLY_DUE_DAYS = 14;
export const NO_REPLY_PATHS = ['가족', '본인', '지인'];

const CRI_ORDER = ['a', 'b', 'c', 'd', 'e'];
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface WorkQueueItem {
    kind: 'referral' | 'suicideAttempter';
    key: string;
    name: string;
    assignee: string;
    team?: string;
    criLevel?: string;
    date: string;
    days: number;
    noRecord?: boolean;
}

export interface WorkQueue {
    followUps: WorkQueueItem[];
    neglected: WorkQueueItem[];
    unanswered: WorkQueueItem[];
}

export type WorkQueueScope = 'mine' | 'team' | 'all';
export type SuicideQueueInclusion = boolean | { readonly assigneeOnly: string };

function toDateKey(value: unknown): string {
    const text = String(value ?? '').trim();
    if (/T\d{2}:\d{2}/.test(text)) {
        const time = new Date(text).getTime();
        if (!Number.isNaN(time)) return new Date(time + KST_OFFSET_MS).toISOString().slice(0, 10);
    }
    const m = text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

function lastRecordDate(record: { notes?: { createdAt: string }[]; latestNoteDate?: string }): string {
    if (Array.isArray(record.notes)) {
        return record.notes.map(note => toDateKey(note.createdAt)).filter(Boolean).sort().pop() || '';
    }
    return toDateKey(record.latestNoteDate);
}

const criRank = (level?: string) => {
    const index = CRI_ORDER.indexOf(level || '');
    return index < 0 ? CRI_ORDER.length : index;
};

/**
 * Derives what staff need to act on today from the ledgers already loaded in the browser:
 * - followUps: open cases whose next contact date is today or past (most overdue first)
 * - neglected: open cases with no next contact date and no record for NEGLECT_DAYS_BY_CRI days
 *   (highest crisis level first, then longest silence)
 * - unanswered: agency referrals without a reply REPLY_DUE_DAYS after receipt (newest first)
 * `today` is a YYYY-MM-DD date in Korean time.
 */
function buildAssigneeTeamMap(
    users?: readonly { name?: string; team?: string; status?: string }[],
    assigneeTeams?: ReadonlyMap<string, string> | Record<string, string>,
): Map<string, string> {
    const map = new Map<string, string>();
    if (Array.isArray(users)) {
        for (const u of users) {
            const name = String(u?.name ?? '').trim();
            const team = String(u?.team ?? '').trim();
            if (!name || !team) continue;
            if (!map.has(name) || u?.status === 'active') {
                map.set(name, team);
            }
        }
    }
    if (assigneeTeams instanceof Map) {
        for (const [k, v] of assigneeTeams.entries()) {
            if (k && v) map.set(String(k).trim(), String(v).trim());
        }
    } else if (assigneeTeams && typeof assigneeTeams === 'object') {
        for (const [k, v] of Object.entries(assigneeTeams)) {
            if (k && v) map.set(String(k).trim(), String(v).trim());
        }
    }
    return map;
}

export function buildWorkQueue({ referrals, suicideAttempters, today, users, assigneeTeams, includeSuicideAttempters = true }: {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    today: string;
    users?: readonly { name?: string; team?: string; status?: string }[];
    assigneeTeams?: ReadonlyMap<string, string> | Record<string, string>;
    includeSuicideAttempters?: SuicideQueueInclusion;
}): WorkQueue {
    const followUps: WorkQueueItem[] = [];
    const neglected: WorkQueueItem[] = [];
    const unanswered: WorkQueueItem[] = [];

    const classifyOpenCase = (base: Omit<WorkQueueItem, 'date' | 'days'>, record: { nextContactDate?: string; notes?: { createdAt: string }[]; latestNoteDate?: string }, receivedOn: string, neglectDays: number) => {
        const nextContact = toDateKey(record.nextContactDate);
        if (nextContact) {
            if (nextContact <= today) followUps.push({ ...base, date: nextContact, days: daysBetween(nextContact, today) });
            return;
        }
        const lastRecord = lastRecordDate(record);
        const since = lastRecord || receivedOn;
        if (since && daysBetween(since, today) >= neglectDays) {
            neglected.push({ ...base, date: since, days: daysBetween(since, today), noRecord: !lastRecord });
        }
    };

    for (const r of referrals) {
        if (!r) continue;
        const base = { kind: 'referral' as const, key: r.refNo, name: r.name, assignee: r.assignee || '', team: r.team, criLevel: r.criLevel };
        const receivedOn = toDateKey(r.requestDate);
        if (r.closureStatus !== '종결') {
            classifyOpenCase(base, r, receivedOn, NEGLECT_DAYS_BY_CRI[r.criLevel] ?? NEGLECT_DAYS_BY_CRI.c);
        }
        const replyPending = !r.reply && r.replyStatus !== '회신완료' && !NO_REPLY_PATHS.includes(r.referralPath);
        if (replyPending && receivedOn && daysBetween(receivedOn, today) >= REPLY_DUE_DAYS) {
            unanswered.push({ ...base, date: receivedOn, days: daysBetween(receivedOn, today) });
        }
    }

    const onlySuicideAssignee =
        typeof includeSuicideAttempters === 'object' && includeSuicideAttempters !== null
            ? includeSuicideAttempters.assigneeOnly
            : undefined;
    const shouldScanSuicideAttempters =
        includeSuicideAttempters === true || Boolean(onlySuicideAssignee && onlySuicideAssignee.trim());

    if (shouldScanSuicideAttempters) {
        const teamByAssignee = buildAssigneeTeamMap(users, assigneeTeams);
        for (const sa of suicideAttempters) {
            if (!sa || sa.processingStatus !== '처리중') continue;
            const assignee = sa.assignee || '';
            if (includeSuicideAttempters !== true && assignee !== onlySuicideAssignee) continue;
            const explicitTeam = 'team' in sa && typeof sa.team === 'string' ? sa.team : '';
            const resolvedTeam = explicitTeam || teamByAssignee.get(assignee.trim());
            const base: Omit<WorkQueueItem, 'date' | 'days'> = {
                kind: 'suicideAttempter',
                key: sa.uid,
                name: sa.name,
                assignee,
                ...(resolvedTeam ? { team: resolvedTeam } : {}),
            };
            classifyOpenCase(base, sa, toDateKey(sa.receiptDate), ATTEMPTER_NEGLECT_DAYS);
        }
    }

    followUps.sort((a, b) => b.days - a.days);
    neglected.sort((a, b) => criRank(a.criLevel) - criRank(b.criLevel) || b.days - a.days);
    unanswered.sort((a, b) => a.days - b.days);
    return { followUps, neglected, unanswered };
}

export function filterWorkQueue(queue: WorkQueue, { scope, userName, team }: { scope: WorkQueueScope; userName: string; team?: string }): WorkQueue {
    if (scope === 'all') return queue;
    const visible = (item: WorkQueueItem) => item.assignee === userName || (scope === 'team' && Boolean(team) && item.team === team);
    return {
        followUps: queue.followUps.filter(visible),
        neglected: queue.neglected.filter(visible),
        unanswered: queue.unanswered.filter(visible),
    };
}
