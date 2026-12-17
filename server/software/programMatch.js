const SAME_WORDS = [
    [/microsoft\s+365|ms\s*365|마이크로소프트\s*365|\bm365\b|office\s*365|오피스\s*365/g, ' microsoft office 365 '],
    [/한컴오피스|한글과컴퓨터|한컴|hancom\s*office|hancom|아래아\s*한글|아래아|한글|\bhwp\b/g, ' hangul '],
    [/윈도우\s*디펜더|마이크로소프트\s*디펜더|windows\s+defender|microsoft\s+defender|디펜더/g, ' defender '],
    [/마이크로소프트|엠에스|\bms\b/g, ' microsoft '],
    [/윈도우즈|윈도우|윈도/g, ' windows '],
    [/오피스/g, ' office '],
    [/안랩/g, ' ahnlab '],
    [/알약/g, ' alyac '],
    [/라이트/g, ' lite '],
    [/네오/g, ' neo '],
    [/줌/g, ' zoom '],
];
const OPTIONAL_WORDS = new Set(['microsoft', 'ahnlab', 'adobe', 'estsecurity', 'estsoft', '이스트시큐리티', '이스트소프트']);

function wordsOf(text) {
    const plain = SAME_WORDS.reduce((current, [pattern, word]) => current.replace(pattern, word), String(text || '').toLowerCase());
    return plain.split(/[^a-z0-9가-힣]+/).filter(Boolean);
}

const requiredWords = (license) => [...new Set(wordsOf(`${license.name} ${license.version || ''}`).filter((word) => !OPTIONAL_WORDS.has(word)))];

/**
 * Licences of the ledger that a computer's own report shows as installed.
 * report: { os: string, antivirus: string[], programs: Array<{ name, version }> }.
 * When several licences fit one program, only the most specific ones are taken.
 */
export function matchedLicenseIds(licenses, report) {
    const programTexts = report.programs.map((program) => `${program.name} ${program.version || ''}`);
    const textsFor = { OS: report.os ? [report.os] : [], ANTIVIRUS: [...report.antivirus, ...programTexts] };
    const matched = new Set();
    const candidates = licenses.map((license) => ({ license, words: requiredWords(license) })).filter(({ words }) => words.length > 0);
    for (const kind of new Set(candidates.map(({ license }) => license.kind))) {
        const ofKind = candidates.filter(({ license }) => license.kind === kind);
        for (const text of textsFor[kind] || programTexts) {
            const present = new Set(wordsOf(text));
            const fitting = ofKind.filter(({ words }) => words.every((word) => present.has(word)));
            const mostSpecific = Math.max(0, ...fitting.map(({ words }) => words.length));
            for (const { license, words } of fitting) if (words.length === mostSpecific) matched.add(license.id);
        }
    }
    return [...matched];
}
