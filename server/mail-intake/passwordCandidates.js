export const MAX_PASSWORD_CANDIDATES = 30;

const KEYWORD = /(?:비밀\s*번호|비번|암호|패스\s*워드|(?<![A-Za-z])(?:password|passwd|pwd|pw|p\/w)(?![A-Za-z]))\s*(?:은|는|:|：|=|-|is)?\s*[:：]?\s*["'“‘(\[]?([A-Za-z0-9!@#$%^&*_.\-]{4,20})/gi;
const DATE = /(?<!\d)(\d{4}|\d{2})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/g;
const DIGITS = /(?<!\d)\d{4,8}(?!\d)/g;

function keywordValues(text) {
    return [...text.matchAll(KEYWORD)].map(m => m[1].replace(/[.,]+$/, '')).filter(v => v.length >= 4);
}

function dateValues(text) {
    return [...text.matchAll(DATE)].flatMap(([, y, m, d]) => {
        const year = y.length === 4 ? y : `${Number(y) > 30 ? '19' : '20'}${y}`;
        const mmdd = m.padStart(2, '0') + d.padStart(2, '0');
        return [year + mmdd, year.slice(2) + mmdd];
    });
}

const digitValues = (text) => text.match(DIGITS) ?? [];

/**
 * Collects passwords a sender may have written for an encrypted attachment, most likely first:
 * values after a keyword ("비밀번호 : 900101"), then dates and digit runs from the subject,
 * attachment names and body. Returned values must never be logged or stored.
 */
export function findPasswordCandidates({ subject = '', body = '', fileNames = [] }) {
    const sources = [
        ['subject', subject],
        ['body', body],
        ['filename', fileNames.map(name => name.replace(/\.[A-Za-z0-9]{1,8}$/, '')).join('\n')],
    ];
    const ordered = [keywordValues, dateValues, digitValues]
        .flatMap(extract => sources.flatMap(([source, text]) => extract(text).map(value => ({ value, source }))));
    const seen = new Set();
    return ordered
        .filter(({ value }) => !seen.has(value) && seen.add(value))
        .slice(0, MAX_PASSWORD_CANDIDATES);
}
