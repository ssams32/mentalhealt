import type { Referral, SuicideAttempterReferral } from '../types';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const BLANK = '미입력';
const TOTAL = '합계';
const CRI_LABELS: Record<string, string> = { a: 'A등급(위기)', b: 'B등급(고위험)', c: 'C등급(중위험)', d: 'D등급(저위험)', e: 'E등급(관찰)' };
const GENDERS = ['남성', '여성', '기타'];
const AGE_GROUPS = ['10세 미만', '10대', '20대', '30대', '40대', '50대', '60대', '70대', '80대 이상', '미상'];

type Cell = string | number;

export interface PerformanceReportSection {
    title: string;
    columns: string[];
    rows: Cell[][];
}

export interface PerformanceReport {
    period: { from: string; to: string };
    summary: { label: string; value: number }[];
    sections: PerformanceReportSection[];
}

export interface PerformanceChartDatum {
    name: string;
    value: number;
}

export interface PerformanceReportCharts {
    referralPath: PerformanceChartDatum[];
    team: PerformanceChartDatum[];
    crisisLevel: PerformanceChartDatum[];
    diagnosis: PerformanceChartDatum[];
    age: PerformanceChartDatum[];
}

function toDateKey(value: unknown): string {
    const text = String(value ?? '').trim();
    if (/T\d{2}:\d{2}/.test(text)) {
        const time = new Date(text).getTime();
        if (!Number.isNaN(time)) return new Date(time + KST_OFFSET_MS).toISOString().slice(0, 10);
    }
    const m = text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

const percent = (count: number, total: number) => (total === 0 ? '0%' : `${Number(((count / total) * 100).toFixed(1))}%`);

function countBy<T>(items: T[], labelOf: (item: T) => string): [string, number][] {
    const counts = new Map<string, number>();
    for (const item of items) {
        const label = labelOf(item) || BLANK;
        counts.set(label, (counts.get(label) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function distribution<T>(title: string, header: string, items: T[], labelOf: (item: T) => string): PerformanceReportSection {
    const rows: Cell[][] = countBy(items, labelOf).map(([label, count]) => [label, count, percent(count, items.length)]);
    return { title, columns: [header, '건수', '비율'], rows: [...rows, [TOTAL, items.length, percent(items.length, items.length)]] };
}

function ageGroupOf(age: unknown): string {
    const n = Number(age);
    if (!Number.isFinite(n) || n <= 0) return '미상';
    if (n < 10) return '10세 미만';
    return n >= 80 ? '80대 이상' : `${Math.floor(n / 10) * 10}대`;
}

function ageByGender(received: Referral[]): PerformanceReportSection {
    const other = GENDERS.length - 1;
    const table = new Map<string, number[]>();
    for (const r of received) {
        const row = table.get(ageGroupOf(r.age)) || GENDERS.map(() => 0);
        row[GENDERS.includes(r.gender) ? GENDERS.indexOf(r.gender) : other] += 1;
        table.set(ageGroupOf(r.age), row);
    }
    const rows: Cell[][] = AGE_GROUPS.filter(group => table.has(group)).map(group => {
        const counts = table.get(group)!;
        return [group, ...counts, counts.reduce((a, b) => a + b, 0)];
    });
    const totals = GENDERS.map((_, i) => rows.reduce((sum, row) => sum + (row[i + 1] as number), 0));
    return { title: '연령대·성별', columns: ['연령대', ...GENDERS, '계'], rows: [...rows, [TOTAL, ...totals, received.length]] };
}

function byStaff(received: Referral[], recordAuthors: string[]): PerformanceReportSection {
    const table = new Map<string, [number, number, number]>();
    const rowOf = (name: string) => {
        const key = name || BLANK;
        if (!table.has(key)) table.set(key, [0, 0, 0]);
        return table.get(key)!;
    };
    for (const r of received) {
        rowOf(r.assignee)[0] += 1;
        if (r.closureStatus === '종결') rowOf(r.assignee)[1] += 1;
    }
    for (const author of recordAuthors) rowOf(author)[2] += 1;
    const rows: Cell[][] = [...table.entries()].sort((a, b) => b[1][0] - a[1][0] || b[1][2] - a[1][2]).map(([name, counts]) => [name, ...counts]);
    const totals = [0, 1, 2].map(i => rows.reduce((sum, row) => sum + (row[i + 1] as number), 0));
    return { title: '담당자별', columns: ['담당자', '신규 접수', '종결', '상담·개입 기록'], rows: [...rows, [TOTAL, ...totals]] };
}

/**
 * Period performance figures for the ledgers. "신규 접수" and every breakdown count referrals whose
 * request date falls in [from, to]; counselling records are counted by the day they were written
 * (Korean time), whichever period their referral was received in.
 */
export function buildPerformanceReport({ referrals, suicideAttempters, from, to }: {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    from: string;
    to: string;
}): PerformanceReport {
    const inPeriod = (value: unknown) => {
        const key = toDateKey(value);
        return key !== '' && key >= from && key <= to;
    };
    const received = referrals.filter(r => r && inPeriod(r.requestDate));
    const records = referrals.flatMap(r => (r?.notes || []).filter(note => inPeriod(note.createdAt)).map(note => ({ refNo: r.refNo, author: note.author })));
    const attempters = suicideAttempters.filter(sa => sa && inPeriod(sa.receiptDate));
    const count = (test: (r: Referral) => unknown) => received.filter(test).length;

    return {
        period: { from, to },
        summary: [
            { label: '신규 접수', value: received.length },
            { label: '종결', value: count(r => r.closureStatus === '종결') },
            { label: '미종결', value: count(r => r.closureStatus !== '종결') },
            { label: '회신 완료', value: count(r => r.reply || r.replyStatus === '회신완료') },
            { label: '공문 접수', value: count(r => r.writtenRequest) },
            { label: '전화 접수', value: count(r => r.phoneRequest) },
            { label: '경찰 동행', value: count(r => r.policeIntervention) },
            { label: '홈페이지 접수', value: count(r => r.isWebsiteReferral) },
            { label: '메일 접수', value: count(r => r.source === 'mail') },
            { label: '상담·개입 기록', value: records.length },
            { label: '기록이 있었던 대상자', value: new Set(records.map(record => record.refNo)).size },
            { label: '자살시도자 신규 접수', value: attempters.length },
        ],
        sections: [
            distribution('의뢰경로별', '의뢰경로', received, r => r.referralPath),
            distribution('팀별', '팀', received, r => r.team),
            distribution('위기등급별', '위기등급', received, r => CRI_LABELS[r.criLevel]),
            distribution('조치결과별', '조치결과', received, r => r.actionResult),
            distribution('진단명별', '진단명', received, r => r.diagnosisName),
            distribution('지역별', '지역', received, r => r.region),
            ageByGender(received),
            byStaff(received, records.map(record => record.author)),
            distribution('자살시도자 처리구분별', '처리구분', attempters, sa => sa.processingStatus),
            distribution('자살시도자 등록 여부별', '등록 여부', attempters, sa => sa.registrationStatus),
        ],
    };
}

/** Spreadsheet layout of a report: title, period, summary, then each section under its own heading. */
export function performanceReportToRows(report: PerformanceReport, centerName: string): Cell[][] {
    return [
        [`${centerName} 실적 보고서`],
        ['기간', `${report.period.from} ~ ${report.period.to}`],
        [],
        ['총괄'],
        ['항목', '건수'],
        ...report.summary.map(item => [item.label, item.value]),
        ...report.sections.flatMap(section => [[], [section.title], section.columns, ...section.rows]),
    ];
}

export function buildPerformanceReportCharts(report: PerformanceReport): PerformanceReportCharts {
    const extract = (title: string, valueColumn: string): PerformanceChartDatum[] => {
        const target = report.sections.find(section => section.title === title);
        if (!target) return [];
        const valueIndex = target.columns.indexOf(valueColumn);
        if (valueIndex < 0) return [];
        return target.rows
            .filter((row, index) => !(index === target.rows.length - 1 && row[0] === TOTAL))
            .map(row => ({ name: String(row[0] ?? BLANK), value: Number(row[valueIndex] ?? 0) }))
            .filter(item => Number.isFinite(item.value) && item.value > 0);
    };

    return {
        referralPath: extract('의뢰경로별', '건수'),
        team: extract('팀별', '건수'),
        crisisLevel: extract('위기등급별', '건수'),
        diagnosis: extract('진단명별', '건수'),
        age: extract('연령대·성별', '계'),
    };
}

export interface MonthlyReferralCharts {
    period: { from: string; to: string; label: string };
    totalReferrals: number;
    charts: PerformanceReportCharts;
}

export function monthDateRange(month: string): { from: string; to: string; monthNumber: number; lastDay: number } {
    const [year, monthNumber] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    return {
        from: `${month}-01`,
        to: `${month}-${String(lastDay).padStart(2, '0')}`,
        monthNumber,
        lastDay,
    };
}

export function emptyPerformanceReportCharts(): PerformanceReportCharts {
    return {
        referralPath: [],
        team: [],
        crisisLevel: [],
        diagnosis: [],
        age: [],
    };
}

export function buildMonthlyReferralCharts({ referrals, month }: {
    referrals: Referral[];
    month: string;
}): MonthlyReferralCharts {
    const { from, to, monthNumber, lastDay } = monthDateRange(month);
    const report = buildPerformanceReport({
        referrals,
        suicideAttempters: [],
        from,
        to,
    });
    const totalReferrals = report.summary.find(item => item.label === '신규 접수')?.value ?? 0;
    return {
        period: {
            from,
            to,
            label: `해당 월(${monthNumber}월 1일~${lastDay}일) 기준`,
        },
        totalReferrals,
        charts: buildPerformanceReportCharts(report),
    };
}

export function previousMonthRange(today: string): { from: string; to: string } {
    const [year, month] = today.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 2, 1));
    const last = new Date(Date.UTC(year, month - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
