interface StatReferral { team?: string; requestDate?: unknown; closureStatus?: string; referralPath?: string }
interface StatAttempter { receiptDate?: unknown; processingStatus?: string }

export interface ConsentCount { referred: number; consented: number; rate: number | null }

export interface HomeKeyStats {
    year: number;
    month: number;
    teams: Array<{ team: string; ongoing: number; closed: number; thisMonth: number; thisYear: number }>;
    referrals: { thisYear: number; thisMonth: number; byPath: Array<{ path: string; count: number }> };
    consent: { year: ConsentCount; month: ConsentCount };
}

const OPEN_STATUS = '미종결';
const CONSENTED_STATUS = '서비스동의';
const BLANK_PATH = '미입력';

const yearMonthOf = (value: unknown): string => {
    const match = String(value ?? '').match(/(\d{4})\D+(\d{1,2})\D+\d{1,2}/);
    return match ? `${match[1]}-${match[2].padStart(2, '0')}` : '';
};

const consentOf = (attempters: StatAttempter[]): ConsentCount => {
    const consented = attempters.filter(attempter => attempter.processingStatus === CONSENTED_STATUS).length;
    return { referred: attempters.length, consented, rate: attempters.length ? Math.round((consented / attempters.length) * 100) : null };
};

/**
 * Figures for the home screen: each team's open and closed referrals and what it received this month
 * and this year, the year's referrals by referral path, and the share of suicide attempters referred
 * this year and this month who consented to the service. `today` is a YYYY-MM-DD date.
 */
export function buildHomeKeyStats({ referrals, suicideAttempters, teams, today }: {
    referrals: StatReferral[];
    suicideAttempters: StatAttempter[];
    teams: string[];
    today: string;
}): HomeKeyStats {
    const thisMonth = today.slice(0, 7);
    const thisYear = today.slice(0, 4);
    const inYear = (value: unknown) => yearMonthOf(value).startsWith(`${thisYear}-`);
    const inMonth = (value: unknown) => yearMonthOf(value) === thisMonth;
    const ofYear = referrals.filter(referral => inYear(referral.requestDate));
    const pathCounts = new Map<string, number>();
    for (const referral of ofYear) {
        const path = (referral.referralPath || '').trim() || BLANK_PATH;
        pathCounts.set(path, (pathCounts.get(path) || 0) + 1);
    }
    return {
        year: Number(thisYear),
        month: Number(thisMonth.slice(5)),
        teams: teams.map(team => {
            const own = referrals.filter(referral => referral.team === team);
            return {
                team,
                ongoing: own.filter(referral => referral.closureStatus === OPEN_STATUS).length,
                closed: own.filter(referral => referral.closureStatus !== OPEN_STATUS).length,
                thisMonth: own.filter(referral => inMonth(referral.requestDate)).length,
                thisYear: own.filter(referral => inYear(referral.requestDate)).length,
            };
        }),
        referrals: {
            thisYear: ofYear.length,
            thisMonth: referrals.filter(referral => inMonth(referral.requestDate)).length,
            byPath: [...pathCounts].map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path, 'ko')),
        },
        consent: {
            year: consentOf(suicideAttempters.filter(attempter => inYear(attempter.receiptDate))),
            month: consentOf(suicideAttempters.filter(attempter => inMonth(attempter.receiptDate))),
        },
    };
}
