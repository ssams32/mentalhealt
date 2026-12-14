import type {
    CaseGroup, CaseManagementNumbers, CaseMeetingSource, ContactMethod, ContactsByAssignee, CounselorPerformance,
    ExcelEmergency, MemberSheetEntry, Referral, RegistrationEntry, SuicideAttempterReferral,
} from '../types';

export const PROGRAMS = ['회복', '청년', '아동/청소년', '자살'] as const;
export type Program = typeof PROGRAMS[number];

export const CHILD_ADOLESCENT_MAX_AGE = 18;
export const AGE_BANDS = ['10대', '20대', '30대', '40대', '50세~64세', '노인(65세 이상)'];

export const BY_AGE = '나이';
export const REPORT_GROUPS = [...PROGRAMS, BY_AGE, ''] as const;
export type ReportGroup = typeof REPORT_GROUPS[number];

/** Which report group each team, and each sub-team of the team that has them, is counted under. */
export interface ReportGrouping {
    teams: { name: string; report?: ReportGroup }[];
    subTeamParent: string;
    subTeamReports: Record<string, ReportGroup>;
}

type MonthCells<T> = (T | null)[];

export const CASE_GROUPS: CaseGroup[] = ['adult', 'youth', 'suicide'];
export const UNASSIGNED_TEAM = '팀 미지정';
const CONTACT_METHODS: ContactMethod[] = ['phone', 'online', 'visit', 'walkIn'];
const REFERRAL_ORIGIN = '의뢰대장';

export interface StaffTeamMember {
    name: string;
    team: string;
    status?: string;
}

export interface StaffTeamLookup {
    teams: readonly string[];
    users?: readonly StaffTeamMember[];
    extraStaff?: readonly StaffTeamMember[];
    subTeamParent?: string;
    subTeams?: readonly string[];
}

export interface TeamCaseManagementRow {
    team: string;
    isUnassigned?: boolean;
    registered: number | null;
    registeredMale: number | null;
    registeredFemale: number | null;
    discharged: number | null;
    contacts: number | null;
    phone: number | null;
    online: number | null;
    visit: number | null;
    walkIn: number | null;
}

export interface TeamCaseManagementSummary {
    rows: TeamCaseManagementRow[];
    total: TeamCaseManagementRow;
}

export interface EmergencyCandidate {
    key: string;
    origin: string;
    suggested: boolean;
    date: string;
    name: string;
    agency: string;
    intervention: string;
    police: boolean;
    action: string;
    assignee: string;
}

export interface CaseMeetingReport {
    month: string;
    registrants: { assignee: string; name: string; gender: string; program: string; age: number | null; registeredDate: string; diagnosis: string }[];
    monthlyReferrals: { label: string; counts: MonthCells<number> }[];
    unclassifiedReferrals: number;
    attempterConsent: { label: string; counts: MonthCells<number | string> }[];
    emergencyCandidates: EmergencyCandidate[];
}

/**
 * Programme a referral is counted under in the case-meeting report: the report group of its team, or of its
 * sub-team when the team is the one with sub-teams; BY_AGE splits at CHILD_ADOLESCENT_MAX_AGE into 아동/청소년 and 청년.
 */
export function programOf(referral: Pick<Referral, 'team' | 'subTeam' | 'age'>, grouping: ReportGrouping): Program | null {
    const group = grouping.subTeamParent && referral.team === grouping.subTeamParent
        ? grouping.subTeamReports[referral.subTeam || '']
        : grouping.teams.find(team => team.name === referral.team)?.report;
    if (group === BY_AGE) {
        const age = Number(referral.age);
        return age > 0 && age <= CHILD_ADOLESCENT_MAX_AGE ? '아동/청소년' : '청년';
    }
    return group || null;
}

export function maskName(name: string): string {
    const chars = [...(name || '').trim()];
    return chars.length < 2 ? chars.join('') : [chars[0], '0', ...chars.slice(2)].join('');
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function toDateKey(value: unknown): string {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : new Date(value.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
    const text = String(value ?? '').trim();
    const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
    const m = compact || text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

function ageOn(birthDate: string, onDate: string): number | null {
    if (!birthDate || !onDate) return null;
    const [by, bm, bd] = birthDate.split('-').map(Number);
    const [y, m, d] = onDate.split('-').map(Number);
    return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

const HEADER_SEARCH_ROWS = 10;

/**
 * Reads one member list of the MHIS 등퇴록대장 (rows as arrays): 등록_리스트 with dateTitle '등록일',
 * 퇴록_리스트 with '퇴록일', or the 기준일 회원수_리스트 roster with null. Columns are found by their
 * titles, wherever they sit; a sheet without a member-name column (and the date column, when one is
 * asked for) yields nothing. Member names are masked before anything is kept.
 */
export function parseMemberSheet(rows: unknown[][], dateTitle: string | null): MemberSheetEntry[] {
    const columnTitles: [keyof MemberSheetEntry, string[]][] = [
        ['name', ['회원명']],
        ['date', dateTitle ? [dateTitle] : []],
        ['assignee', ['등록처리자', '퇴록처리자', '담당자', '사례관리자']],
        ['gender', ['성별']],
        ['program', ['사업구분']],
        ['birthDate', ['생년월일']],
        ['diagnosis', ['1순위진단명', '진단명']],
    ];
    const titlesOf = (row: unknown[]) => row.map(cell => String(cell ?? '').replace(/\s/g, ''));
    const columnsOf = (titles: string[]) => Object.fromEntries(columnTitles.map(([field, candidates]) => {
        const hit = candidates.map(candidate => titles.findIndex(title => title.includes(candidate))).find(index => index >= 0);
        return [field, hit ?? -1];
    })) as Record<keyof MemberSheetEntry, number>;
    const isHeader = (columns: Record<keyof MemberSheetEntry, number>) => columns.name >= 0
        && (dateTitle ? columns.date >= 0 : columns.birthDate >= 0 || columns.gender >= 0 || columns.program >= 0);

    const headerIndex = rows.slice(0, HEADER_SEARCH_ROWS).findIndex(row => isHeader(columnsOf(titlesOf(row || []))));
    if (headerIndex < 0) return [];
    const columns = columnsOf(titlesOf(rows[headerIndex]));
    const cell = (row: unknown[], field: keyof MemberSheetEntry) => (columns[field] >= 0 ? row[columns[field]] : '');
    const text = (row: unknown[], field: keyof MemberSheetEntry) => String(cell(row, field) ?? '').trim();

    return rows.slice(headerIndex + 1)
        .filter(row => row && text(row, 'name') && (!dateTitle || toDateKey(cell(row, 'date'))))
        .map(row => ({
            assignee: text(row, 'assignee'),
            name: maskName(text(row, 'name')),
            gender: text(row, 'gender'),
            program: text(row, 'program'),
            birthDate: toDateKey(cell(row, 'birthDate')),
            date: toDateKey(cell(row, 'date')),
            diagnosis: text(row, 'diagnosis'),
        }));
}

export function parseRegistrationSheet(rows: unknown[][]): RegistrationEntry[] {
    return parseMemberSheet(rows, '등록일').map(({ date, ...entry }) => ({ ...entry, registeredDate: date }));
}

/**
 * Which case-management table a record belongs to: suicide-prevention staff or programme → 자살,
 * child/adolescent staff, division or programme → 아동/청소년, everything else → 성인.
 */
export function caseGroupOf({ department = '', division = '', program = '' }: { department?: string; division?: string; program?: string }): CaseGroup {
    if (/자살/.test(`${department} ${program}`)) return 'suicide';
    if (/아동|청소년|아청/.test(`${department} ${division} ${program}`)) return 'youth';
    return 'adult';
}

export function addContact(contacts: CaseMeetingSource['contacts'], { date, group, method }: { date: string; group: CaseGroup; method: ContactMethod }): void {
    const month = date.slice(0, 7);
    const byGroup = (contacts[month] ||= {});
    const byMethod = (byGroup[group] ||= {});
    byMethod[method] = (byMethod[method] || 0) + 1;
}

export function addAssigneeContact(contactsByAssignee: ContactsByAssignee, { date, assignee, method }: { date: string; assignee: string; method: ContactMethod }): void {
    const month = date.slice(0, 7);
    const byAssignee = (contactsByAssignee[month] ||= {});
    const key = String(assignee ?? '').trim();
    const byMethod = (byAssignee[key] ||= {});
    byMethod[method] = (byMethod[method] || 0) + 1;
}

const AGE_BAND_FLOORS = [0, 20, 30, 40, 50, 65];
const ageBandOf = (age: number) => AGE_BAND_FLOORS.reduce((band, floor, index) => (age >= floor ? index : band), 0);

/**
 * Case-management numbers of one report month, taken from the Excel files analysed in the
 * case-analysis system: contacts by method, registrations and discharges within the month, and the
 * roster by age band and gender as of the month end. A figure whose source sheet was not uploaded
 * is null; treatment support is never filled.
 */
export function buildCaseManagementAuto({ source, registrations, month }: {
    source: CaseMeetingSource | null | undefined;
    registrations: Pick<RegistrationEntry, 'program' | 'registeredDate'>[];
    month: string;
}): { period: { from: string; to: string }; numbers: Record<CaseGroup, CaseManagementNumbers> } | null {
    if (!source) return null;
    const [year, monthNumber] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = `${month}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, '0')}`;
    const inPeriod = (date: string) => date >= from && date <= to;
    const hasContacts = Object.keys(source.contacts).length > 0;

    const numbers = Object.fromEntries(CASE_GROUPS.map(group => {
        const members = source.roster.filter(member => caseGroupOf({ program: member.program }) === group);
        const ages = members.map(member => ageOn(member.birthDate, to)).filter((age): age is number => age !== null);
        const genderCount = (initial: string) => (members.length ? members.filter(member => member.gender.startsWith(initial)).length : null);
        const contact = (method: ContactMethod) => (hasContacts ? source.contacts[month]?.[group]?.[method] || 0 : null);
        const inGroup = (program: string) => caseGroupOf({ program }) === group;
        return [group, {
            ages: AGE_BANDS.map((_, band) => (ages.length ? ages.filter(age => ageBandOf(age) === band).length : null)),
            registered: registrations.length ? registrations.filter(r => inGroup(r.program) && inPeriod(r.registeredDate)).length : null,
            discharged: source.discharges.length ? source.discharges.filter(d => inGroup(d.program) && inPeriod(d.date)).length : null,
            male: genderCount('남'),
            female: genderCount('여'),
            phone: contact('phone'),
            online: contact('online'),
            visit: contact('visit'),
            walkIn: contact('walkIn'),
            treatmentSupport: null,
        }];
    })) as Record<CaseGroup, CaseManagementNumbers>;
    return { period: { from, to }, numbers };
}

/**
 * Emergency-intervention candidates of a month: records flagged as emergencies in the analysed
 * Excel files (suggested) and every referral received that month (to be picked by hand).
 */
export function emergencyCandidatesOf({ referrals, excelEmergencies, month }: {
    referrals: Referral[];
    excelEmergencies: ExcelEmergency[];
    month: string;
}): EmergencyCandidate[] {
    const inMonth = (value: unknown) => toDateKey(value).startsWith(`${month}-`);
    const fromReferrals = referrals.filter(r => r && inMonth(r.requestDate)).map(r => ({
        key: r.refNo,
        origin: REFERRAL_ORIGIN,
        suggested: false,
        date: toDateKey(r.requestDate),
        name: maskName(r.name),
        agency: r.requestAgency || r.referralPath || '',
        intervention: r.interventionContent || '',
        police: Boolean(r.policeIntervention),
        action: r.actionResult || '',
        assignee: r.assignee || '',
    }));
    const seen = new Map<string, number>();
    const fromExcel = excelEmergencies.filter(e => e && inMonth(e.date)).map(e => {
        const base = `xl:${e.source}:${e.date}:${e.name}:${e.assignee}`;
        const occurrence = (seen.get(base) || 0) + 1;
        seen.set(base, occurrence);
        return { key: `${base}:${occurrence}`, origin: e.source, suggested: true, date: e.date, name: e.name, agency: e.agency, intervention: e.intervention, police: false, action: e.action, assignee: e.assignee };
    });
    return [...fromReferrals, ...fromExcel].sort((a, b) => a.date.localeCompare(b.date));
}

export function selectedEmergencyKeys(candidates: EmergencyCandidate[], selection: { emergencyRefNos: string[]; emergencyExcluded: string[] }): string[] {
    return candidates
        .filter(candidate => (candidate.suggested && !selection.emergencyExcluded.includes(candidate.key)) || selection.emergencyRefNos.includes(candidate.key))
        .map(candidate => candidate.key);
}

function monthCells<T>(reportMonthIndex: number, valueOf: (monthIndex: number) => T): MonthCells<T> {
    return Array.from({ length: 12 }, (_, i) => (i <= reportMonthIndex ? valueOf(i) : null));
}

/**
 * Figures of the monthly case-meeting report that come from the ledgers. `month` is YYYY-MM;
 * `registrations` are the 등록_리스트 rows kept from the uploaded 등퇴록대장 and `excelEmergencies`
 * the emergency records kept from the analysed Excel files.
 * Yearly tables run from January to the report month; later months are null (left blank).
 */
export function buildCaseMeetingReport({ referrals, suicideAttempters, registrations, excelEmergencies, month, grouping, staffLookup }: {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    registrations: RegistrationEntry[];
    excelEmergencies: ExcelEmergency[];
    month: string;
    grouping: ReportGrouping;
    staffLookup?: StaffTeamLookup;
}): CaseMeetingReport {
    const year = month.slice(0, 4);
    const reportMonthIndex = Number(month.slice(5, 7)) - 1;
    const monthIndexInYear = (value: unknown) => {
        const key = toDateKey(value);
        return key.startsWith(`${year}-`) ? Number(key.slice(5, 7)) - 1 : -1;
    };
    const inMonth = (value: unknown) => toDateKey(value).startsWith(`${month}-`);

    const registrants = registrations
        .filter(entry => entry && inMonth(entry.registeredDate))
        .map(entry => ({
            assignee: entry.assignee,
            name: entry.name,
            gender: entry.gender,
            program: resolveRegistrantProgram(entry.program, entry.assignee, staffLookup),
            age: ageOn(entry.birthDate, entry.registeredDate),
            registeredDate: entry.registeredDate,
            diagnosis: entry.diagnosis,
        }))
        .sort((a, b) => a.registeredDate.localeCompare(b.registeredDate));

    const byProgram = new Map<Program, number[]>(PROGRAMS.map(p => [p, Array(12).fill(0)]));
    let unclassifiedReferrals = 0;
    for (const r of referrals) {
        const monthIndex = r ? monthIndexInYear(r.requestDate) : -1;
        if (monthIndex < 0 || monthIndex > reportMonthIndex) continue;
        const program = programOf(r, grouping);
        if (program) byProgram.get(program)![monthIndex] += 1;
        else unclassifiedReferrals += 1;
    }
    const monthlyReferrals = [
        ...PROGRAMS.map(p => ({ label: p as string, counts: monthCells(reportMonthIndex, i => byProgram.get(p)![i]) })),
        { label: '총', counts: monthCells(reportMonthIndex, i => PROGRAMS.reduce((sum, p) => sum + byProgram.get(p)![i], 0)) },
    ];

    const referred = Array(12).fill(0);
    const consented = Array(12).fill(0);
    for (const sa of suicideAttempters) {
        const monthIndex = sa ? monthIndexInYear(sa.receiptDate) : -1;
        if (monthIndex < 0) continue;
        referred[monthIndex] += 1;
        if (sa.processingStatus === '서비스동의') consented[monthIndex] += 1;
    }
    const attempterConsent = [
        { label: '의뢰자', counts: monthCells<number | string>(reportMonthIndex, i => referred[i]) },
        { label: '동의자', counts: monthCells<number | string>(reportMonthIndex, i => consented[i]) },
        { label: '동의율', counts: monthCells<number | string>(reportMonthIndex, i => (referred[i] === 0 ? '-' : `${Math.round((consented[i] / referred[i]) * 100)}%`)) },
    ];

    const emergencyCandidates = emergencyCandidatesOf({ referrals, excelEmergencies, month });

    return { month, registrants, monthlyReferrals, unclassifiedReferrals, attempterConsent, emergencyCandidates };
}

/** Totals of a hand-entered case-management table: head count by age band, contacts by method (treatment support is separate). */
export function caseManagementTotals(numbers: Partial<CaseManagementNumbers>): { headCount: number; contacts: number } {
    const sum = (values: (number | null | undefined)[]) => values.reduce<number>((total, value) => total + (Number(value) || 0), 0);
    return {
        headCount: sum(numbers.ages || []),
        contacts: sum([numbers.phone, numbers.online, numbers.visit, numbers.walkIn]),
    };
}

export function emptyCaseManagementNumbers(): CaseManagementNumbers {
    return { ages: AGE_BANDS.map(() => null), registered: null, discharged: null, male: null, female: null, phone: null, online: null, visit: null, walkIn: null, treatmentSupport: null };
}

const normalizeStaffName = (value: string): string =>
    value.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');

export function resolveTeamForAssignee(
    assignee: string | null | undefined,
    {
        teams,
        users = [],
        extraStaff = [],
        subTeamParent = '',
        subTeams = [],
    }: StaffTeamLookup,
): string {
    const trimmed = String(assignee ?? '').trim();
    if (!trimmed) return UNASSIGNED_TEAM;
    const normalized = normalizeStaffName(trimmed);
    const validTeams = new Set(teams.map(t => String(t ?? '').trim()).filter(Boolean));
    const validSubTeams = new Set(subTeams.map(t => String(t ?? '').trim()).filter(Boolean));
    const parentTrimmed = String(subTeamParent ?? '').trim();

    const toConfiguredTeam = (rawTeam: string | undefined): string | null => {
        const candidate = String(rawTeam ?? '').trim();
        if (!candidate) return null;
        if (validTeams.has(candidate)) return candidate;
        if (parentTrimmed && validTeams.has(parentTrimmed) && validSubTeams.has(candidate)) return parentTrimmed;
        return null;
    };

    const matchByName = <T extends StaffTeamMember>(list: readonly T[]): T[] => {
        const exact = list.filter(s => s && typeof s.name === 'string' && s.name.trim() === trimmed);
        if (exact.length > 0) return exact;
        if (!normalized) return [];
        return list.filter(s => s && typeof s.name === 'string' && normalizeStaffName(s.name) === normalized);
    };

    const extraMatches = matchByName(extraStaff);
    if (extraMatches.length > 0) {
        const fromExtra = toConfiguredTeam(extraMatches[extraMatches.length - 1]?.team);
        if (fromExtra) return fromExtra;
    }

    const userMatches = matchByName(users);
    if (userMatches.length > 0) {
        const active = userMatches.filter(u => (u.status || 'active') === 'active');
        const pool = active.length > 0 ? active : userMatches;
        const fromUser = toConfiguredTeam(pool[0]?.team);
        if (fromUser) return fromUser;
    }

    return UNASSIGNED_TEAM;
}

export function registrantProgramForTeam(team: string | null | undefined): string {
    const compact = String(team ?? '').replace(/\s+/g, '');
    if (!compact || compact === UNASSIGNED_TEAM.replace(/\s+/g, '')) return '';
    if (compact.includes('자살')) return '자살예방팀';
    if (/아동|청소년|아청/.test(compact)) return '아동청소년';
    if (compact.includes('회복')) return '회복지원사업';
    if (compact.includes('증진')) return '청년정신건강';
    return '';
}

export function resolveRegistrantProgram(
    program: string | null | undefined,
    assignee: string | null | undefined,
    staffLookup?: StaffTeamLookup,
): string {
    const existing = String(program ?? '').trim();
    if (existing) return existing;
    if (!staffLookup) return '';
    return registrantProgramForTeam(resolveTeamForAssignee(assignee, staffLookup));
}

function sessionTypeToContactMethod(type: string): ContactMethod | null {
    if (type === 'phone') return 'phone';
    if (type === 'online') return 'online';
    if (type === 'visit') return 'visit';
    if (type === 'inOffice') return 'walkIn';
    return null;
}

function resolveMonthAssigneeContacts(
    source: CaseMeetingSource | null | undefined,
    counselorPerformance: readonly Pick<CounselorPerformance, 'counselorName' | 'allSessions'>[],
    month: string,
): Record<string, Partial<Record<ContactMethod, number>>> | null {
    if (!source) return null;
    if (source.contactsByAssignee !== undefined) {
        const hasAny = Object.keys(source.contacts).length > 0 || Object.keys(source.contactsByAssignee).length > 0;
        return hasAny ? (source.contactsByAssignee[month] || {}) : null;
    }
    if (Object.keys(source.contacts).length === 0 || counselorPerformance.length === 0) return null;

    const derived: Record<string, Partial<Record<ContactMethod, number>>> = {};
    for (const perf of counselorPerformance) {
        if (!perf) continue;
        const assigneeKey = String(perf.counselorName ?? '').trim();
        for (const session of perf.allSessions || []) {
            if (!session || (session.category !== 'individual' && session.category !== 'resource')) continue;
            if (!toDateKey(session.date).startsWith(`${month}-`)) continue;
            const method = sessionTypeToContactMethod(session.type);
            if (!method) continue;
            const bucket = (derived[assigneeKey] ||= {});
            bucket[method] = (bucket[method] || 0) + 1;
        }
    }

    const matchesCenterTotals = CONTACT_METHODS.every(method => {
        const centerTotal = CASE_GROUPS.reduce((sum, group) => sum + (source.contacts[month]?.[group]?.[method] || 0), 0);
        const derivedTotal = Object.values(derived).reduce((sum, byMethod) => sum + (byMethod[method] || 0), 0);
        return derivedTotal === centerTotal;
    });
    return matchesCenterTotals ? derived : null;
}

export function buildTeamCaseManagementSummary({
    source,
    registrations,
    counselorPerformance = [],
    month,
    teams,
    users = [],
    extraStaff = [],
    subTeamParent = '',
    subTeams = [],
}: {
    source: CaseMeetingSource | null | undefined;
    registrations: readonly Pick<RegistrationEntry, 'assignee' | 'gender' | 'registeredDate'>[];
    counselorPerformance?: readonly Pick<CounselorPerformance, 'counselorName' | 'allSessions'>[];
    month: string;
    teams: readonly string[];
    users?: readonly StaffTeamMember[];
    extraStaff?: readonly StaffTeamMember[];
    subTeamParent?: string;
    subTeams?: readonly string[];
}): TeamCaseManagementSummary {
    const [year, monthNumber] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = `${month}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, '0')}`;
    const inPeriod = (value: string) => {
        const key = toDateKey(value);
        return Boolean(key && key >= from && key <= to);
    };

    const orderedTeams: string[] = [];
    for (const raw of teams) {
        const name = String(raw ?? '').trim();
        if (name && name !== UNASSIGNED_TEAM && !orderedTeams.includes(name)) orderedTeams.push(name);
    }

    const staffLookup = { teams: orderedTeams, users, extraStaff, subTeamParent, subTeams };
    const hasRegistrations = registrations.length > 0;
    const hasDischarges = Boolean(source && source.discharges.length > 0 && source.discharges.some(d => d && typeof d.assignee === 'string'));
    const monthContactsByAssignee = resolveMonthAssigneeContacts(source, counselorPerformance, month);
    const hasContacts = monthContactsByAssignee !== null;

    interface MutableCounts {
        registered: number;
        registeredMale: number;
        registeredFemale: number;
        discharged: number;
        phone: number;
        online: number;
        visit: number;
        walkIn: number;
    }

    const buckets = new Map<string, MutableCounts>(
        [...orderedTeams, UNASSIGNED_TEAM].map(team => [team, {
            registered: 0,
            registeredMale: 0,
            registeredFemale: 0,
            discharged: 0,
            phone: 0,
            online: 0,
            visit: 0,
            walkIn: 0,
        }]),
    );

    const bucketOf = (assignee: string | undefined) => {
        const team = resolveTeamForAssignee(assignee, staffLookup);
        return buckets.get(team) || buckets.get(UNASSIGNED_TEAM)!;
    };

    if (hasRegistrations) {
        for (const entry of registrations) {
            if (!entry || !inPeriod(entry.registeredDate)) continue;
            const bucket = bucketOf(entry.assignee);
            bucket.registered += 1;
            const gender = String(entry.gender ?? '').trim();
            if (gender.startsWith('남')) bucket.registeredMale += 1;
            else if (gender.startsWith('여')) bucket.registeredFemale += 1;
        }
    }

    if (hasDischarges && source) {
        for (const discharge of source.discharges) {
            if (!discharge || !inPeriod(discharge.date)) continue;
            bucketOf(discharge.assignee).discharged += 1;
        }
    }

    if (monthContactsByAssignee) {
        for (const [assignee, byMethod] of Object.entries(monthContactsByAssignee)) {
            if (!byMethod) continue;
            const bucket = bucketOf(assignee);
            for (const method of CONTACT_METHODS) {
                bucket[method] += byMethod[method] || 0;
            }
        }
    }

    const toRow = (team: string, counts: MutableCounts, isUnassigned = false): TeamCaseManagementRow => {
        const contactsTotal = counts.phone + counts.online + counts.visit + counts.walkIn;
        return {
            team,
            ...(isUnassigned ? { isUnassigned: true } : {}),
            registered: hasRegistrations ? counts.registered : null,
            registeredMale: hasRegistrations ? counts.registeredMale : null,
            registeredFemale: hasRegistrations ? counts.registeredFemale : null,
            discharged: hasDischarges ? counts.discharged : null,
            contacts: hasContacts ? contactsTotal : null,
            phone: hasContacts ? counts.phone : null,
            online: hasContacts ? counts.online : null,
            visit: hasContacts ? counts.visit : null,
            walkIn: hasContacts ? counts.walkIn : null,
        };
    };

    const rows = [
        ...orderedTeams.map(team => toRow(team, buckets.get(team)!)),
        toRow(UNASSIGNED_TEAM, buckets.get(UNASSIGNED_TEAM)!, true),
    ];

    const sumField = (available: boolean, pick: (row: TeamCaseManagementRow) => number | null): number | null =>
        available ? rows.reduce((sum, row) => sum + (pick(row) ?? 0), 0) : null;

    const total: TeamCaseManagementRow = {
        team: '합계',
        registered: sumField(hasRegistrations, r => r.registered),
        registeredMale: sumField(hasRegistrations, r => r.registeredMale),
        registeredFemale: sumField(hasRegistrations, r => r.registeredFemale),
        discharged: sumField(hasDischarges, r => r.discharged),
        contacts: sumField(hasContacts, r => r.contacts),
        phone: sumField(hasContacts, r => r.phone),
        online: sumField(hasContacts, r => r.online),
        visit: sumField(hasContacts, r => r.visit),
        walkIn: sumField(hasContacts, r => r.walkIn),
    };

    return { rows, total };
}
