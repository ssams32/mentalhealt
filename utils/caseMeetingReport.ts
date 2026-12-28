import type {
    CaseGroup, CaseManagementNumbers, CaseMeetingSource, CaseMeetingTreatmentSupport, ContactMethod, ContactsByAssignee, CounselorPerformance,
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

export interface DepartmentLedgerRow {
    team: string;
    isUnassigned?: boolean;
    registered: number | null;
    cumulativeRegistered: number | null;
    discharged: number | null;
    cumulativeDischarged: number | null;
    activeHeadcount: number | null;
}

export interface DepartmentLedgerSummary {
    rows: DepartmentLedgerRow[];
    total: DepartmentLedgerRow;
}

export interface DepartmentCounselingRow {
    team: string;
    isUnassigned?: boolean;
    individual: number | null;
    resource: number | null;
    total: number;
    phone: number;
    online: number;
    visit: number;
    walkIn: number;
    other: number;
}

export interface DepartmentCounselingSummary {
    hasCategoryBreakdown: boolean;
    rows: DepartmentCounselingRow[];
    total: DepartmentCounselingRow;
}

export interface UnassignedAssigneeDiagnostic {
    assignee: string;
    registered: number;
    discharged: number;
    activeHeadcount: number;
    counseling: number;
    total: number;
}

export interface CaseMeetingClassificationDiagnostics {
    unassignedAssignees: UnassignedAssigneeDiagnostic[];
    totals: {
        unassignedRecords: number;
    };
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
export function programOf(
    referral: { team?: string; subTeam?: string; age?: number | string | null },
    grouping: ReportGrouping,
): Program | null {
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
const MAX_EXCEL_DATE_SERIAL = 2958465;

function formatValidDateParts(year: number, month: number, day: number): string {
    if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return '';
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return '';
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function excelSerialToIsoDate(serial: number): string {
    if (!Number.isFinite(serial) || serial < 1 || serial > MAX_EXCEL_DATE_SERIAL) return '';
    const utcDate = new Date((Math.floor(serial) - 25569) * 86400000);
    return Number.isNaN(utcDate.getTime()) ? '' : utcDate.toISOString().slice(0, 10);
}

function toDateKey(value: unknown): string {
    if (value == null || value === '') return '';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : new Date(value.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
    if (typeof value === 'number' && value >= 1 && value <= MAX_EXCEL_DATE_SERIAL) {
        return excelSerialToIsoDate(value);
    }
    const text = String(value).trim();
    if (!text) return '';
    const compact = text.match(/^(\d{4})(\d{2})(\d{2})(?:\D|$)/);
    if (compact) return formatValidDateParts(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    const delimited = text.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
    if (delimited) return formatValidDateParts(Number(delimited[1]), Number(delimited[2]), Number(delimited[3]));
    if (/^\d{1,7}(?:\.\d+)?$/.test(text)) {
        return excelSerialToIsoDate(Number(text));
    }
    return '';
}

function ageOn(birthDate: string, onDate: string): number | null {
    if (!birthDate || !onDate) return null;
    const [by, bm, bd] = birthDate.split('-').map(Number);
    const [y, m, d] = onDate.split('-').map(Number);
    return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

const HEADER_SEARCH_ROWS = 30;
const REPEATED_HEADER_NAMES = new Set(['회원명', '성명', '이름', '대상자명', '대상자']);
const REPEATED_HEADER_REGNOS = new Set(['회원등록번호', '등록번호', '회원번호', '대상자번호']);
const SUMMARY_ROW_TOKENS = new Set(['합계', '총계', '소계', '계', '평균']);
const NAME_EXCLUDE_RE = /기관|진단|사업|보호자|의뢰자|담당|상담|처리|등록자|부서|팀/;
const AUX_ROSTER_TITLES = ['기관명', '나이', '연령', '등록일', '등록일자', '관리구분'];

export interface MemberSheetEntryWithRegNo extends MemberSheetEntry {
    regNo: string;
}

type ParsedSheetField = keyof MemberSheetEntry | 'regNo';

function normalizeMemberRegNoText(raw: unknown): string {
    if (raw == null || raw === '') return '';
    let str = String(raw).trim();
    if (!str) return '';
    if (REPEATED_HEADER_REGNOS.has(str.replace(/\s+/g, ''))) return '';
    if (str.includes('.') || /e/i.test(str)) {
        const num = Number(str);
        if (!Number.isNaN(num) && Number.isFinite(num)) str = String(BigInt(Math.floor(num)));
    }
    return str.replace(/[^a-zA-Z0-9]/g, '');
}

function expandDateCandidates(dateTitle: string | null): string[] {
    if (!dateTitle) return [];
    const compact = dateTitle.replace(/\s+/g, '');
    if (compact === '등록일') return ['등록일', '등록일자', '등록년월일', '최초등록일', '신규등록일', '사례등록일'];
    if (compact === '퇴록일') return ['퇴록일', '퇴록일자', '퇴록년월일', '종결일', '종결일자'];
    return [compact];
}

function findMatchingColumnIndices(
    titles: readonly string[],
    candidates: readonly string[],
    options?: { exclude?: RegExp; exactOnlySet?: ReadonlySet<string> },
): number[] {
    const indices: number[] = [];
    const pushUnique = (idx: number) => {
        if (idx >= 0 && !indices.includes(idx)) indices.push(idx);
    };
    for (const candidate of candidates) {
        titles.forEach((title, idx) => {
            if (title && title === candidate) pushUnique(idx);
        });
    }
    for (const candidate of candidates) {
        if (options?.exactOnlySet?.has(candidate)) continue;
        titles.forEach((title, idx) => {
            if (!title) return;
            if (options?.exclude && options.exclude.test(title)) return;
            if (title.includes(candidate)) pushUnique(idx);
        });
    }
    return indices;
}

export function parseMemberSheetWithRegNo(rows: unknown[][], dateTitle: string | null): MemberSheetEntryWithRegNo[] {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const dateCandidates = expandDateCandidates(dateTitle);
    const exactOnlyProgram = new Set(['구분']);
    const titlesOf = (row: unknown[]) => (Array.isArray(row) ? row : []).map(cell => String(cell ?? '').replace(/\s+/g, ''));

    const columnsOf = (titles: string[]): Record<ParsedSheetField, number[]> => ({
        name: findMatchingColumnIndices(titles, ['회원명', '대상자명', '성명', '이름', '대상자'], { exclude: NAME_EXCLUDE_RE }),
        regNo: findMatchingColumnIndices(titles, ['회원등록번호', '등록번호', '회원번호', '대상자번호']),
        date: findMatchingColumnIndices(titles, dateCandidates),
        assignee: findMatchingColumnIndices(titles, ['주담당자', '사례관리자', '사례담당자', '담당자', '등록처리자', '퇴록처리자', '상담자', '상담사', '등록자', '처리자']),
        gender: findMatchingColumnIndices(titles, ['성별', '성별구분']),
        program: findMatchingColumnIndices(titles, ['신규사업구분', '사업구분', '회원구분', '대상자구분', '대상구분', '질환구분', '사업유형', '사업명', '세부사업', '관리구분', '구분'], { exactOnlySet: exactOnlyProgram }),
        birthDate: findMatchingColumnIndices(titles, ['생년월일', '출생년월일', '출생일', '생일']),
        diagnosis: findMatchingColumnIndices(titles, ['1순위진단명', '주진단명', '진단명']),
    });

    const hasAuxColumn = (titles: string[]) =>
        AUX_ROSTER_TITLES.some(aux => titles.some(t => t === aux || (aux !== '나이' && t.includes(aux))));

    const isHeader = (cols: Record<ParsedSheetField, number[]>, titles: string[]) => {
        const hasIdentity = cols.name.length > 0 || cols.regNo.length > 0;
        if (!hasIdentity) return false;
        if (dateTitle) return cols.date.length > 0;
        const hasRichMeta = cols.birthDate.length > 0
            || cols.gender.length > 0
            || cols.program.length > 0
            || cols.assignee.length > 0
            || cols.diagnosis.length > 0
            || hasAuxColumn(titles);
        const hasBothIdentity = cols.name.length > 0 && cols.regNo.length > 0;
        return hasBothIdentity || hasRichMeta;
    };

    const mergeHeaderTitles = (upper: string[], lower: string[]): string[] => {
        const len = Math.max(upper.length, lower.length);
        return Array.from({ length: len }, (_, idx) => lower[idx] || upper[idx] || '');
    };

    const looksLikeHeaderFragment = (titles: string[]) => {
        const nonEmpty = titles.filter(Boolean);
        if (nonEmpty.length < 2) return false;
        const cols = columnsOf(titles);
        const hitCount = Object.values(cols).filter(arr => arr.length > 0).length + (hasAuxColumn(titles) ? 1 : 0);
        return hitCount >= 1 && !nonEmpty.some(t => /^\d{6,}$/.test(t));
    };

    const searchLimit = Math.min(HEADER_SEARCH_ROWS, rows.length);
    let dataStartIndex = -1;
    let resolvedColumns: Record<ParsedSheetField, number[]> | null = null;

    for (let i = 0; i < searchLimit; i += 1) {
        const curTitles = titlesOf(rows[i] || []);
        const nextTitles = i + 1 < searchLimit ? titlesOf(rows[i + 1] || []) : [];

        if (nextTitles.length > 0 && looksLikeHeaderFragment(curTitles) && looksLikeHeaderFragment(nextTitles)) {
            const nextCols = columnsOf(nextTitles);
            const nextAddsColumns = Object.values(nextCols).some(arr => arr.length > 0)
                && nextTitles.some((t, idx) => Boolean(t) && !curTitles[idx]);
            if (nextAddsColumns) {
                const combined = mergeHeaderTitles(curTitles, nextTitles);
                const combinedCols = columnsOf(combined);
                if (isHeader(combinedCols, combined)) {
                    resolvedColumns = combinedCols;
                    dataStartIndex = i + 2;
                    break;
                }
            }
        }

        const curCols = columnsOf(curTitles);
        if (isHeader(curCols, curTitles)) {
            resolvedColumns = curCols;
            dataStartIndex = i + 1;
            break;
        }
    }

    if (!resolvedColumns || dataStartIndex < 0) return [];
    const cols = resolvedColumns;

    const firstCell = (row: unknown[], field: ParsedSheetField): unknown => {
        for (const idx of cols[field]) {
            const val = row[idx];
            if (val != null && String(val).trim() !== '') return val;
        }
        return '';
    };
    const firstText = (row: unknown[], field: ParsedSheetField): string => String(firstCell(row, field) ?? '').trim();

    const out: MemberSheetEntryWithRegNo[] = [];
    for (const row of rows.slice(dataStartIndex)) {
        if (!Array.isArray(row)) continue;
        const rawName = firstText(row, 'name');
        const compactName = rawName.replace(/\s+/g, '');
        if (REPEATED_HEADER_NAMES.has(compactName) || SUMMARY_ROW_TOKENS.has(compactName)) continue;

        const rawRegCell = firstText(row, 'regNo');
        if (REPEATED_HEADER_REGNOS.has(rawRegCell.replace(/\s+/g, ''))) continue;

        const firstNonEmptyToken = row
            .map(c => String(c ?? '').replace(/\s+/g, ''))
            .find(Boolean) || '';
        if (SUMMARY_ROW_TOKENS.has(firstNonEmptyToken)) continue;

        const regNo = normalizeMemberRegNoText(rawRegCell);
        if (cols.name.length > 0) {
            if (!rawName) continue;
        } else if (!regNo) {
            continue;
        }

        const parsedDate = toDateKey(firstCell(row, 'date'));
        if (dateTitle && !parsedDate) continue;

        out.push({
            assignee: firstText(row, 'assignee'),
            name: rawName ? maskName(rawName) : '',
            gender: firstText(row, 'gender'),
            program: firstText(row, 'program'),
            birthDate: toDateKey(firstCell(row, 'birthDate')),
            date: parsedDate,
            diagnosis: firstText(row, 'diagnosis'),
            regNo,
        });
    }
    return out;
}

/**
 * Reads one member list of the MHIS 등퇴록대장 (rows as arrays): 등록_리스트 with dateTitle '등록일',
 * 퇴록_리스트 with '퇴록일', or the 기준일 회원수_리스트 roster with null. Columns are found by their
 * titles, wherever they sit; member names are masked before anything is kept.
 */
export function parseMemberSheet(rows: unknown[][], dateTitle: string | null): MemberSheetEntry[] {
    return parseMemberSheetWithRegNo(rows, dateTitle).map(({ regNo: _regNo, ...entry }) => entry);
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

export const TREATMENT_SUPPORT_FIELDS: readonly { key: keyof CaseMeetingTreatmentSupport; label: string }[] = [
    { key: 'national', label: '치료비 지원 (국도비)' },
    { key: 'child', label: '아동 치료비' },
    { key: 'youngAdult', label: '청년 치료비' },
    { key: 'suicideAttempter', label: '자살시도자 치료비 지원' },
];

export function emptyTreatmentSupport(): CaseMeetingTreatmentSupport {
    return { national: null, child: null, youngAdult: null, suicideAttempter: null };
}

function toTreatmentSupportCount(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export function resolveTreatmentSupport(
    input?: {
        treatmentSupport?: Partial<CaseMeetingTreatmentSupport> | null;
        caseManagement?: Partial<Record<CaseGroup, Partial<CaseManagementNumbers>>> | null;
    } | null,
): CaseMeetingTreatmentSupport {
    const explicit = input?.treatmentSupport;
    if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) {
        return {
            national: toTreatmentSupportCount(explicit.national),
            child: toTreatmentSupportCount(explicit.child),
            youngAdult: toTreatmentSupportCount(explicit.youngAdult),
            suicideAttempter: toTreatmentSupportCount(explicit.suicideAttempter),
        };
    }
    const cm = input?.caseManagement;
    return {
        national: toTreatmentSupportCount(cm?.adult?.treatmentSupport),
        child: toTreatmentSupportCount(cm?.youth?.treatmentSupport),
        youngAdult: null,
        suicideAttempter: toTreatmentSupportCount(cm?.suicide?.treatmentSupport),
    };
}

const normalizeStaffName = (value: string): string =>
    value.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');

const extractBaseStaffName = (value: string): string => {
    const norm = normalizeStaffName(value);
    if (!norm) return '';
    return norm
        .replace(/\([^)]*\)/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\/.*$/, '')
        .replace(/(?:님|선생님|상담사|담당자)$/, '');
};

function matchStaffByName<T extends StaffTeamMember>(
    list: readonly T[],
    trimmed: string,
    normalized: string,
    resolveTeamKey: (member: T) => string | null,
): T[] {
    const exact = list.filter(s => s && typeof s.name === 'string' && s.name.trim() === trimmed);
    if (exact.length > 0) return exact;
    if (normalized) {
        const normMatches = list.filter(s => s && typeof s.name === 'string' && normalizeStaffName(s.name) === normalized);
        if (normMatches.length > 0) return normMatches;
    }
    const baseTarget = extractBaseStaffName(trimmed);
    if (baseTarget.length < 2) return [];
    const baseMatches = list.filter(s => s && typeof s.name === 'string' && extractBaseStaffName(s.name) === baseTarget);
    if (baseMatches.length === 0) return [];
    const distinctKeys = new Set(baseMatches.map(resolveTeamKey).filter(Boolean));
    return distinctKeys.size <= 1 ? baseMatches : [];
}

function parseCompoundSubTeam(rawTeam: string, parentTrimmed: string, validSubTeams: ReadonlySet<string>): string {
    const candidate = String(rawTeam ?? '').trim();
    if (!candidate) return '';
    if (validSubTeams.has(candidate)) return candidate;
    if (parentTrimmed && candidate.startsWith(parentTrimmed)) {
        const remainder = candidate
            .slice(parentTrimmed.length)
            .replace(/^[\s\-/·:()[\]]+|[\s\-/·:()[\]]+$/g, '');
        if (remainder && validSubTeams.has(remainder)) return remainder;
    }
    return '';
}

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
        if (parentTrimmed && validTeams.has(parentTrimmed)) {
            if (validSubTeams.has(candidate)) return parentTrimmed;
            if (parseCompoundSubTeam(candidate, parentTrimmed, validSubTeams)) return parentTrimmed;
        }
        return null;
    };

    const extraMatches = matchStaffByName(extraStaff, trimmed, normalized, s => toConfiguredTeam(s.team));
    if (extraMatches.length > 0) {
        const fromExtra = toConfiguredTeam(extraMatches[extraMatches.length - 1]?.team);
        if (fromExtra) return fromExtra;
    }

    const userMatches = matchStaffByName(users, trimmed, normalized, u => toConfiguredTeam(u.team));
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

function listOrderedTeams(teams: readonly string[]): string[] {
    const ordered: string[] = [];
    for (const raw of teams) {
        const name = String(raw ?? '').trim();
        if (name && name !== UNASSIGNED_TEAM && !ordered.includes(name)) ordered.push(name);
    }
    return ordered;
}

function monthBounds(month: string): {
    yearFrom: string;
    from: string;
    to: string;
    inPeriod: (value: unknown) => boolean;
    inYearToDate: (value: unknown) => boolean;
} {
    const [year, monthNumber] = month.split('-').map(Number);
    const yearFrom = `${String(year).padStart(4, '0')}-01-01`;
    const from = `${month}-01`;
    const to = `${month}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, '0')}`;
    const inPeriod = (value: unknown) => {
        const key = toDateKey(value);
        return Boolean(key && key >= from && key <= to);
    };
    const inYearToDate = (value: unknown) => {
        const key = toDateKey(value);
        return Boolean(key && key >= yearFrom && key <= to);
    };
    return { yearFrom, from, to, inPeriod, inYearToDate };
}

const AGE_DEPENDENT_PROGRAM_PREFIX_RE = /^(성인|일반정신|지역사회정신|정신건강증진|증진사업|노인|중독|알코올|우울)/;

export function classifyProgramText(rawProgram: string | null | undefined, age: number | null = null): Program | null {
    const compact = String(rawProgram ?? '').replace(/\s+/g, '');
    if (!compact) return null;
    if (/자살|생명존중|생명사랑|유족|응급실기반|자해/.test(compact)) return '자살';
    if (/아동|청소년|아청|소아|초등|중등|고등|학령|학생/.test(compact)) return '아동/청소년';
    if (/청년|초발|조기중재|조기정신증/.test(compact)) return '청년';
    if (/회복|중증|만성|재활/.test(compact)) return '회복';
    if (AGE_DEPENDENT_PROGRAM_PREFIX_RE.test(compact)) {
        if (age !== null && age > 0 && age <= CHILD_ADOLESCENT_MAX_AGE) return '아동/청소년';
        if (age !== null && age > CHILD_ADOLESCENT_MAX_AGE && age <= 34) return '청년';
        if (/정신건강증진|증진사업/.test(compact) && age === null) return '청년';
        return '회복';
    }
    return null;
}

export function isSuicideDomainTeam(team: string, grouping?: ReportGrouping): boolean {
    const trimmed = String(team ?? '').trim();
    if (!trimmed || trimmed === UNASSIGNED_TEAM) return false;
    if (grouping?.subTeamParent && trimmed === grouping.subTeamParent.trim()) return false;
    const configured = grouping?.teams.find(t => t.name === trimmed)?.report;
    if (configured) return configured === '자살';
    return classifyProgramText(trimmed) === '자살';
}

export function isSuicideDomainSubTeam(subTeam: string, grouping?: ReportGrouping): boolean {
    const trimmed = String(subTeam ?? '').trim();
    if (!trimmed) return false;
    const configured = grouping?.subTeamReports?.[trimmed];
    if (configured) return configured === '자살';
    return classifyProgramText(trimmed) === '자살';
}

interface LedgerDiagnosticCollector {
    unassigned: Map<string, { registered: number; discharged: number; activeHeadcount: number; counseling: number }>;
}

function createDiagnosticCollector(): LedgerDiagnosticCollector {
    return {
        unassigned: new Map(),
    };
}

const BLANK_ASSIGNEE_LABEL = '(담당자 공란)';

function addUnassignedDiagnostic(
    collector: LedgerDiagnosticCollector | undefined,
    rawAssignee: string | undefined,
    field: 'registered' | 'discharged' | 'activeHeadcount' | 'counseling',
    amount = 1,
): void {
    if (!collector || amount <= 0) return;
    const key = String(rawAssignee ?? '').trim() || BLANK_ASSIGNEE_LABEL;
    const cur = collector.unassigned.get(key) || { registered: 0, discharged: 0, activeHeadcount: 0, counseling: 0 };
    cur[field] += amount;
    collector.unassigned.set(key, cur);
}

function finalizeClassificationDiagnostics(
    collector: LedgerDiagnosticCollector,
): CaseMeetingClassificationDiagnostics {
    const unassignedAssignees: UnassignedAssigneeDiagnostic[] = [...collector.unassigned.entries()]
        .map(([assignee, counts]) => ({
            assignee,
            ...counts,
            total: counts.registered + counts.discharged + counts.activeHeadcount + counts.counseling,
        }))
        .filter(item => item.total > 0)
        .sort((a, b) => b.total - a.total || a.assignee.localeCompare(b.assignee, 'ko'));

    return {
        unassignedAssignees,
        totals: {
            unassignedRecords: unassignedAssignees.reduce((sum, item) => sum + item.total, 0),
        },
    };
}

export function buildDepartmentLedgerSummary({
    month,
    teams,
    users = [],
    extraStaff = [],
    subTeamParent = '',
    subTeams = [],
    grouping,
    registrations = [],
    source = null,
    _diagnostics,
}: {
    month: string;
    teams: readonly string[];
    users?: readonly StaffTeamMember[];
    extraStaff?: readonly StaffTeamMember[];
    subTeamParent?: string;
    subTeams?: readonly string[];
    grouping?: Pick<ReportGrouping, 'subTeamParent'>;
    registrations?: readonly Partial<RegistrationEntry>[];
    source?: CaseMeetingSource | null;
    _diagnostics?: LedgerDiagnosticCollector;
}): DepartmentLedgerSummary {
    const { inPeriod, inYearToDate } = monthBounds(month);
    const orderedTeams = listOrderedTeams(teams);
    const staffLookup: StaffTeamLookup = {
        teams: orderedTeams,
        users,
        extraStaff,
        subTeamParent: grouping?.subTeamParent || subTeamParent,
        subTeams,
    };

    const hasRegistrations = registrations.length > 0;
    const hasDischarges = Boolean(
        source && source.discharges.length > 0 && source.discharges.some(d => d && typeof d.assignee === 'string'),
    );
    const hasActiveHeadcount = Boolean(
        source && source.roster.length > 0 && source.roster.some(r => r && typeof r.assignee === 'string'),
    );

    interface MutableLedgerCounts {
        registered: number;
        cumulativeRegistered: number;
        discharged: number;
        cumulativeDischarged: number;
        activeHeadcount: number;
    }

    const emptyLedgerCounts = (): MutableLedgerCounts => ({
        registered: 0,
        cumulativeRegistered: 0,
        discharged: 0,
        cumulativeDischarged: 0,
        activeHeadcount: 0,
    });

    const bucketsByTeam = new Map<string, MutableLedgerCounts>(
        [...orderedTeams, UNASSIGNED_TEAM].map(team => [team, emptyLedgerCounts()]),
    );

    const recordItem = (
        assignee: string | undefined,
        fields: readonly (keyof MutableLedgerCounts)[],
        diagField: 'registered' | 'discharged' | 'activeHeadcount',
    ) => {
        const team = resolveTeamForAssignee(assignee, staffLookup);
        if (team === UNASSIGNED_TEAM) {
            addUnassignedDiagnostic(_diagnostics, assignee, diagField);
        }
        const counts = bucketsByTeam.get(team) || bucketsByTeam.get(UNASSIGNED_TEAM)!;
        for (const field of fields) {
            counts[field] += 1;
        }
    };

    if (hasRegistrations) {
        for (const entry of registrations) {
            if (!entry || !inYearToDate(entry.registeredDate)) continue;
            const fields: (keyof MutableLedgerCounts)[] = inPeriod(entry.registeredDate)
                ? ['registered', 'cumulativeRegistered']
                : ['cumulativeRegistered'];
            recordItem(entry.assignee, fields, 'registered');
        }
    }

    if (hasDischarges && source) {
        for (const discharge of source.discharges) {
            if (!discharge || !inYearToDate(discharge.date)) continue;
            const fields: (keyof MutableLedgerCounts)[] = inPeriod(discharge.date)
                ? ['discharged', 'cumulativeDischarged']
                : ['cumulativeDischarged'];
            recordItem(discharge.assignee, fields, 'discharged');
        }
    }

    if (hasActiveHeadcount && source) {
        for (const member of source.roster) {
            if (!member) continue;
            recordItem(member.assignee, ['activeHeadcount'], 'activeHeadcount');
        }
    }

    const toLedgerRow = (
        label: string,
        counts: MutableLedgerCounts,
        isUnassigned = false,
    ): DepartmentLedgerRow => ({
        team: label,
        ...(isUnassigned ? { isUnassigned: true } : {}),
        registered: hasRegistrations ? counts.registered : null,
        cumulativeRegistered: hasRegistrations ? counts.cumulativeRegistered : null,
        discharged: hasDischarges ? counts.discharged : null,
        cumulativeDischarged: hasDischarges ? counts.cumulativeDischarged : null,
        activeHeadcount: hasActiveHeadcount ? counts.activeHeadcount : null,
    });

    const rows: DepartmentLedgerRow[] = [
        ...orderedTeams.map(team => toLedgerRow(team, bucketsByTeam.get(team)!)),
        toLedgerRow(UNASSIGNED_TEAM, bucketsByTeam.get(UNASSIGNED_TEAM)!, true),
    ];

    const sumNullable = (available: boolean, pick: (row: DepartmentLedgerRow) => number | null): number | null =>
        available ? rows.reduce((sum, row) => sum + (pick(row) ?? 0), 0) : null;

    const total: DepartmentLedgerRow = {
        team: '합계',
        registered: sumNullable(hasRegistrations, r => r.registered),
        cumulativeRegistered: sumNullable(hasRegistrations, r => r.cumulativeRegistered),
        discharged: sumNullable(hasDischarges, r => r.discharged),
        cumulativeDischarged: sumNullable(hasDischarges, r => r.cumulativeDischarged),
        activeHeadcount: sumNullable(hasActiveHeadcount, r => r.activeHeadcount),
    };

    return { rows, total };
}

export type CounselingSessionWithHints = CounselorPerformance['allSessions'][number] & {
    program?: string;
    age?: number | null;
    subTeam?: string;
};

export interface CounselorPerformanceWithHints {
    counselorName: string;
    department?: string;
    allSessions: readonly CounselingSessionWithHints[];
}

function collectYtdAssigneeContacts(
    contactsByAssignee: ContactsByAssignee,
    month: string,
): Record<string, Partial<Record<ContactMethod, number>>> {
    const yearPrefix = `${month.slice(0, 4)}-`;
    const aggregated: Record<string, Partial<Record<ContactMethod, number>>> = {};
    for (const [monthKey, byAssignee] of Object.entries(contactsByAssignee)) {
        if (!byAssignee || !monthKey.startsWith(yearPrefix) || monthKey > month) continue;
        for (const [assignee, byMethod] of Object.entries(byAssignee)) {
            if (!byMethod) continue;
            const bucket = (aggregated[assignee] ||= {});
            for (const method of CONTACT_METHODS) {
                bucket[method] = (bucket[method] || 0) + (byMethod[method] || 0);
            }
        }
    }
    return aggregated;
}

export function buildDepartmentCounselingSummary({
    month,
    teams,
    users = [],
    extraStaff = [],
    subTeamParent = '',
    subTeams = [],
    grouping,
    counselorPerformance = [],
    source = null,
    _diagnostics,
}: {
    month: string;
    teams: readonly string[];
    users?: readonly StaffTeamMember[];
    extraStaff?: readonly StaffTeamMember[];
    subTeamParent?: string;
    subTeams?: readonly string[];
    grouping?: Pick<ReportGrouping, 'subTeamParent'>;
    counselorPerformance?: readonly CounselorPerformanceWithHints[];
    source?: CaseMeetingSource | null;
    _diagnostics?: LedgerDiagnosticCollector;
}): DepartmentCounselingSummary {
    const { inYearToDate } = monthBounds(month);
    const orderedTeams = listOrderedTeams(teams);
    const staffLookup: StaffTeamLookup = {
        teams: orderedTeams,
        users,
        extraStaff,
        subTeamParent: grouping?.subTeamParent || subTeamParent,
        subTeams,
    };

    interface MutableCounselingBucket {
        individual: number;
        resource: number;
        phone: number;
        online: number;
        visit: number;
        walkIn: number;
        other: number;
    }

    const emptyCounselingBucket = (): MutableCounselingBucket => ({
        individual: 0,
        resource: 0,
        phone: 0,
        online: 0,
        visit: 0,
        walkIn: 0,
        other: 0,
    });

    const bucketsByTeam = new Map<string, MutableCounselingBucket>(
        [...orderedTeams, UNASSIGNED_TEAM].map(team => [team, emptyCounselingBucket()]),
    );

    const hasCounselorSessions = counselorPerformance.some(perf =>
        Boolean(perf && (perf.allSessions || []).some(s => s && s.category !== 'general')),
    );
    const hasStoredAssigneeContacts = Boolean(
        source?.contactsByAssignee && Object.keys(source.contactsByAssignee).length > 0,
    );
    const fallbackAssigneeContacts = !hasCounselorSessions && hasStoredAssigneeContacts && source?.contactsByAssignee
        ? collectYtdAssigneeContacts(source.contactsByAssignee, month)
        : null;
    const hasCategoryBreakdown = hasCounselorSessions || fallbackAssigneeContacts === null;

    if (hasCounselorSessions) {
        for (const perf of counselorPerformance) {
            if (!perf) continue;
            const team = resolveTeamForAssignee(perf.counselorName, staffLookup);
            const bucket = bucketsByTeam.get(team) || bucketsByTeam.get(UNASSIGNED_TEAM)!;
            for (const session of perf.allSessions || []) {
                if (!session || session.category === 'general') continue;
                if (!inYearToDate(session.date)) continue;
                if (team === UNASSIGNED_TEAM) {
                    addUnassignedDiagnostic(_diagnostics, perf.counselorName, 'counseling');
                }
                if (session.category === 'resource') bucket.resource += 1;
                else bucket.individual += 1;
                const method = sessionTypeToContactMethod(session.type);
                if (method) bucket[method] += 1;
                else bucket.other += 1;
            }
        }
    } else if (fallbackAssigneeContacts) {
        for (const [assignee, byMethod] of Object.entries(fallbackAssigneeContacts)) {
            if (!byMethod) continue;
            const team = resolveTeamForAssignee(assignee, staffLookup);
            const bucket = bucketsByTeam.get(team) || bucketsByTeam.get(UNASSIGNED_TEAM)!;
            let addedCount = 0;
            for (const method of CONTACT_METHODS) {
                const count = byMethod[method] || 0;
                bucket[method] += count;
                addedCount += count;
            }
            if (addedCount > 0 && team === UNASSIGNED_TEAM) {
                addUnassignedDiagnostic(_diagnostics, assignee, 'counseling', addedCount);
            }
        }
    }

    const toRow = (
        label: string,
        bucket: MutableCounselingBucket,
        isUnassigned = false,
    ): DepartmentCounselingRow => {
        const methodSum = bucket.phone + bucket.online + bucket.visit + bucket.walkIn + bucket.other;
        const categorySum = bucket.individual + bucket.resource;
        return {
            team: label,
            ...(isUnassigned ? { isUnassigned: true } : {}),
            individual: hasCategoryBreakdown ? bucket.individual : null,
            resource: hasCategoryBreakdown ? bucket.resource : null,
            total: hasCategoryBreakdown ? categorySum : methodSum,
            phone: bucket.phone,
            online: bucket.online,
            visit: bucket.visit,
            walkIn: bucket.walkIn,
            other: bucket.other,
        };
    };

    const rows = [
        ...orderedTeams.map(team => toRow(team, bucketsByTeam.get(team)!)),
        toRow(UNASSIGNED_TEAM, bucketsByTeam.get(UNASSIGNED_TEAM)!, true),
    ];

    const sumNum = (pick: (row: DepartmentCounselingRow) => number) =>
        rows.reduce((sum, row) => sum + pick(row), 0);

    const total: DepartmentCounselingRow = {
        team: '합계',
        individual: hasCategoryBreakdown ? rows.reduce((sum, row) => sum + (row.individual ?? 0), 0) : null,
        resource: hasCategoryBreakdown ? rows.reduce((sum, row) => sum + (row.resource ?? 0), 0) : null,
        total: sumNum(r => r.total),
        phone: sumNum(r => r.phone),
        online: sumNum(r => r.online),
        visit: sumNum(r => r.visit),
        walkIn: sumNum(r => r.walkIn),
        other: sumNum(r => r.other),
    };

    return {
        hasCategoryBreakdown,
        rows,
        total,
    };
}

export function buildDepartmentSummaries(
    ledgerInput: Omit<Parameters<typeof buildDepartmentLedgerSummary>[0], '_diagnostics'>,
    counselingInput: Omit<Parameters<typeof buildDepartmentCounselingSummary>[0], '_diagnostics'>,
): {
    ledgerSummary: DepartmentLedgerSummary;
    counselingSummary: DepartmentCounselingSummary;
    diagnostics: CaseMeetingClassificationDiagnostics;
} {
    const collector = createDiagnosticCollector();
    const ledgerSummary = buildDepartmentLedgerSummary({ ...ledgerInput, _diagnostics: collector });
    const counselingSummary = buildDepartmentCounselingSummary({ ...counselingInput, _diagnostics: collector });
    const diagnostics = finalizeClassificationDiagnostics(collector);

    return {
        ledgerSummary,
        counselingSummary,
        diagnostics,
    };
}
